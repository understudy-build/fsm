import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Release = "old" | "new"
type Operation = "render" | "report" | "approve" | "publish"
const procedures: Record<Release, Operation[]> = {
  old: ["render", "approve", "publish"],
  new: ["render", "report", "approve", "publish"],
}
type Call = { op: Operation; result: string }
cases("original/durability/history", {
  initial: {
    calls: [] as Call[],
    incompatible: null as number | null,
    reused: [] as string[],
  },
  steps: {
    run(s, { release, limit }: { release: Release; limit?: number }) {
      s.reused = []
      s.incompatible = null
      const outputs: { _tag: "invoke"; op: Operation }[] = []
      for (const [index, op] of procedures[release].slice(0, limit).entries()) {
        const record = s.calls[index]
        if (record) {
          if (record.op !== op) {
            s.incompatible = index
            break
          }
          s.reused.push(record.result)
        } else {
          outputs.push({ _tag: "invoke", op })
          s.calls.push({ op, result: op + "#" + index })
        }
      }
      return outputs
    },
  },
}).runs(({ run }) => {
  const original = run({ release: "old", limit: 2 })
  const resume = run({ release: "old" })
  const upgrade = run({ release: "new" })
  const published = {
    incompatible: null,
    reused: ["render#0", "approve#1"],
    $outputs: [{ _tag: "invoke" as const, op: "publish" as const }],
  }
  const mismatch = { incompatible: 1, reused: ["render#0"], $outputs: [] }
  return {
    Unchanged: [[original, { incompatible: null }, resume, published]],
    Early: [
      [
        run({ release: "old", limit: 1 }),
        { incompatible: null },
        upgrade,
        {
          reused: ["render#0"],
          $outputs: (["report", "approve", "publish"] as const).map((op) => ({
            _tag: "invoke",
            op,
          })),
        },
      ],
    ],
    Late: [[original, { incompatible: null }, upgrade, mismatch]],
    Retry: [
      [original, { incompatible: null }, upgrade, mismatch, upgrade, mismatch, resume, published],
    ],
  }
})

cases("original/durability/long-task", {
  initial: {
    attempt: 1,
    heartbeat: 0,
    progress: 0,
    location: null as string | null,
    outputs: {} as Record<number, string>,
  },
  steps: {
    watch(s, now: number) {
      if (!s.location && now - s.heartbeat >= 30) {
        s.attempt++
        s.progress = 0
        s.heartbeat = now
        return { _tag: "launch", attempt: s.attempt }
      }
      return
    },
    beat(s, { attempt, at, percent }: { attempt: number; at: number; percent: number }) {
      if (attempt > s.attempt) return
      s.heartbeat = at
      s.progress = percent
    },
    complete(s, { attempt, location }: { attempt: number; location: string }) {
      s.outputs[attempt] = location
      s.location = location
      s.progress = 100
    },
  },
}).runs(({ watch, beat, complete }) => ({
  Renew: [
    [
      beat({ attempt: 1, at: 25, percent: 50 }),
      watch(30),
      { attempt: 1, heartbeat: 25, $outputs: [] },
    ],
  ],
  Overlap: [
    [
      watch(30),
      beat({ attempt: 2, at: 35, percent: 70 }),
      { attempt: 2, progress: 70 },
      beat({ attempt: 1, at: 36, percent: 20 }),
      { progress: 20 },
    ],
    [
      complete({ attempt: 2, location: "second" }),
      { location: "second" },
      complete({ attempt: 1, location: "first" }),
      { location: "first", outputs: { 1: "first", 2: "second" }, progress: 100 },
    ],
  ],
  Delay: [
    [
      watch(30),
      { attempt: 2 },
      beat({ attempt: 1, at: 55, percent: 20 }),
      watch(60),
      { attempt: 2, heartbeat: 55, $outputs: [] },
    ],
  ],
}))

type Reminder = "outstanding" | "sent" | "cancelled"
const reminders = { 2: "outstanding", 5: "outstanding", 7: "outstanding" } as Record<
  number,
  Reminder
>
cases("original/durability/overdue", {
  initial: {
    day: 1,
    rows: reminders,
    renewed: false,
    running: false,
    cache: [] as { due: number; eligible: boolean }[],
  },
  steps: {
    renew(s, day: number) {
      s.day = day
      s.renewed = true
      if (!s.running) return
      for (const due of Object.keys(s.rows).map(Number))
        if (s.rows[due] === "outstanding") s.rows[due] = "cancelled"
    },
    scan(s, day: number) {
      s.day = day
      s.running = true
      s.cache = Object.keys(s.rows)
        .map(Number)
        .filter((due) => s.rows[due] === "outstanding" && due <= day)
        .sort((a, b) => a - b)
        .map((due) => ({ due, eligible: !s.renewed }))
    },
    send(s) {
      const eligible = s.cache.filter((row) => row.eligible)
      s.cache = []
      for (const { due } of eligible) s.rows[due] = "sent"
      return eligible.map(({ due }) => ({ _tag: "remind", due }))
    },
  },
}).runs(({ renew, scan, send }) => {
  const all = {
    rows: { 2: "sent", 5: "sent", 7: "sent" } as const,
    $outputs: [2, 5, 7].map((due) => ({ _tag: "remind" as const, due })),
  }
  return {
    Short: [
      [
        scan(3),
        send(),
        { rows: { ...reminders, 2: "sent" }, $outputs: [{ _tag: "remind", due: 2 }] },
      ],
    ],
    Long: [[scan(8), send(), all, scan(8), send(), { $outputs: [] }]],
    Earlier: [[renew(6), scan(8), send(), { rows: reminders, renewed: true, $outputs: [] }]],
    Race: [
      [
        scan(8),
        renew(8),
        { rows: { 2: "cancelled", 5: "cancelled", 7: "cancelled" } },
        send(),
        all,
      ],
    ],
  }
})

const rows = ["A", "B", "C"]
cases("original/durability/poison", {
  initial: {
    cursor: 0,
    failures: 0,
    quarantine: [] as string[],
    destination: [] as string[],
    valid: new Set(["A", "C"]),
  },
  steps: {
    next(s) {
      const row = rows[s.cursor]
      if (!row) return
      if (s.valid.has(row)) s.destination.push(row)
      else if (++s.failures === 3) s.quarantine.push(row)
      else return
      s.cursor++
      s.failures = 0
    },
    restart(s) {
      return { _tag: "resume", row: rows[s.cursor], failures: s.failures }
    },
    repair(s, row: string) {
      s.valid.add(row)
    },
    replay(s, row: string) {
      if (s.quarantine.includes(row) && s.valid.has(row)) s.destination.push(row)
    },
    acknowledge(s, row: string) {
      s.quarantine = s.quarantine.filter((copy) => copy !== row)
    },
    report(s) {
      return { _tag: "status", next: rows[s.cursor] ?? "finished" }
    },
  },
}).runs(({ next, restart, repair, replay, acknowledge, report }) => {
  const twice = [next(), next(), next()] as const
  return {
    Budget: [
      [
        ...twice,
        restart(),
        next(),
        report(),
        {
          quarantine: ["B"],
          failures: 0,
          $outputs: [
            { _tag: "resume", row: "B", failures: 2 },
            { _tag: "status", next: "C" },
          ],
        },
      ],
      [
        next(),
        report(),
        { destination: ["A", "C"], $outputs: [{ _tag: "status", next: "finished" }] },
      ],
    ],
    Repair: [
      [
        ...twice,
        repair("B"),
        next(),
        { destination: ["A", "B"], failures: 0, cursor: 2, quarantine: [] },
      ],
    ],
    Replay: [
      [
        ...twice,
        next(),
        next(),
        repair("B"),
        replay("B"),
        replay("B"),
        { destination: ["A", "C", "B", "B"], quarantine: ["B"] },
        acknowledge("B"),
        { quarantine: [] },
      ],
    ],
  }
})

type Label = { id: number; issued: number }
cases("original/durability/receipt", {
  initial: {
    key: "job",
    reference: null as number | null,
    labels: [] as Label[],
    lookup: {} as Record<string, Label>,
    reply: null as number | null,
  },
  steps: {
    submit(s, hour: number) {
      if (s.reference !== null) return
      let label = s.lookup[s.key]
      if (!label || hour - label.issued >= 24) {
        label = { id: s.labels.length + 1, issued: hour }
        s.labels.push(label)
        s.lookup[s.key] = label
      }
      s.reply = label.id
      return { _tag: "request" as const, key: s.key }
    },
    timeout(s) {
      s.reply = null
    },
    accept(s) {
      if (s.reply !== null) s.reference = s.reply
      s.reply = null
    },
  },
}).runs(({ submit, timeout, accept }) => {
  const first = { id: 1, issued: 0 }
  const lost = [submit(0), timeout()] as const
  const request = { _tag: "request" as const, key: "job" }
  return {
    Quick: [
      [
        ...lost,
        submit(3),
        accept(),
        { reference: 1, labels: [first], $outputs: [request, request] },
      ],
    ],
    Late: [
      [
        ...lost,
        submit(25),
        accept(),
        { reference: 2, labels: [first, { id: 2, issued: 25 }], $outputs: [request, request] },
      ],
    ],
    Boundary: [
      [
        ...lost,
        submit(23),
        timeout(),
        { labels: [first], $outputs: [request, request] },
        submit(24),
        accept(),
        { reference: 2, labels: [first, { id: 2, issued: 24 }], $outputs: [request] },
      ],
    ],
    Complete: [
      [
        submit(0),
        accept(),
        { reference: 1, $outputs: [request] },
        submit(168),
        { labels: [first], $outputs: [] },
      ],
    ],
  }
})

type Decision = "approved" | "rejected"
cases("original/durability/signal", {
  initial: {
    proof: "unpublished",
    audit: [] as Decision[],
    queue: [] as Decision[],
    waiter: null as number | null,
    registering: false,
  },
  steps: {
    dispatch(s) {
      s.registering = true
      return { _tag: "email" }
    },
    persist(s, hour: number) {
      if (s.registering) s.waiter = hour
      s.registering = false
    },
    reply(s, result: Decision) {
      s.audit.push(result)
      if (s.waiter !== null) {
        s.waiter = null
        s.queue.push(result)
      }
    },
    work(s) {
      const result = s.queue.shift()
      if (result) s.proof = result === "approved" ? "published" : "returned"
    },
    restart(s) {
      s.registering = false
    },
    advance(s, hour: number) {
      if (s.waiter === null || hour - s.waiter < 24) return
      s.waiter = hour
      return { _tag: "email" }
    },
  },
}).runs(({ dispatch, persist, reply, work, restart, advance }) => ({
  Normal: [
    [
      dispatch(),
      persist(0),
      reply("approved"),
      work(),
      { proof: "published", audit: ["approved"], waiter: null },
    ],
  ],
  Early: [
    [
      dispatch(),
      reply("approved"),
      persist(0),
      {
        proof: "unpublished",
        audit: ["approved"],
        queue: [],
        waiter: 0,
        $outputs: [{ _tag: "email" }],
      },
    ],
    [
      restart(),
      advance(24),
      { proof: "unpublished", audit: ["approved"], $outputs: [{ _tag: "email" }] },
    ],
  ],
  Delayed: [
    [
      dispatch(),
      persist(0),
      reply("approved"),
      { queue: ["approved"] },
      restart(),
      work(),
      { proof: "published", audit: ["approved"], queue: [] },
    ],
  ],
}))

const milliseconds = { old: 1000, new: 1 }
cases("original/durability/units", {
  initial: {
    position: 40000,
    duration: 120000,
    playing: true,
    stored: null as number | null,
    synced: null as number | null,
  },
  steps: {
    pause(s, release: Release) {
      s.stored = Math.trunc(s.position / milliseconds[release])
      s.playing = false
    },
    sync(s) {
      s.synced = s.stored
    },
    resume(s, { release, remote }: { release: Release; remote?: boolean }) {
      const saved = remote ? s.synced : s.stored
      if (saved === null) return
      s.position = Math.min(saved * milliseconds[release], s.duration)
      s.playing = s.position !== s.duration
    },
  },
}).runs(({ pause, sync, resume }) => ({
  Same: [[pause("old"), resume({ release: "old" }), { playing: true, position: 40000 }]],
  Upgrade: [[pause("old"), resume({ release: "new" }), { playing: true, position: 40 }]],
  Downgrade: [
    [
      pause("new"),
      sync(),
      resume({ release: "old", remote: true }),
      { playing: false, position: 120000 },
    ],
  ],
  "Round trip": [
    [
      pause("old"),
      resume({ release: "new" }),
      pause("new"),
      { position: 40, stored: 40 },
      resume({ release: "old" }),
      { position: 40000, stored: 40 },
    ],
  ],
}))

const releases = { old: ["check", "review", "issue"], new: ["check", "review", "review", "issue"] }
cases("original/durability/upgrade", {
  initial: {
    history: [] as string[],
    complete: false,
    index: 0,
  },
  steps: {
    wake(s, { release, failed }: { release: Release; failed?: boolean }) {
      if (s.complete) return
      const sequence = releases[release]
      const action = sequence[s.index]
      if (!action) return { _tag: "missing", release, index: s.index }
      if (!failed) {
        s.history.push(action)
        s.index++
        s.complete = s.index === sequence.length
      }
      return
    },
  },
}).runs(({ wake }) => {
  const next = wake({ release: "new" }),
    old = wake({ release: "old" })
  const reviewed = { history: ["check", "review", "review"], complete: false, index: 3 }
  return {
    New: [
      [next, next, next, next, { history: ["check", "review", "review", "issue"], complete: true }],
    ],
    Upgrade: [[old, old, next, reviewed]],
    Mixed: [[next, next, old, { complete: true, history: ["check", "review", "issue"] }]],
    Rollback: [
      [
        next,
        next,
        next,
        old,
        { ...reviewed, $outputs: [{ _tag: "missing", release: "old", index: 3 }] },
      ],
    ],
  }
})
