import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Stage = "audio" | "video"
type Handle = "converter" | "writer"
function stage() {
  return { converter: "launching", writer: "launching", stopped: false }
}
const job = { audio: stage(), video: stage(), directory: true, status: "running" }
function drain(s: typeof job, id: Stage) {
  const child = s[id]
  if (child.writer === "flushing") return
  child.stopped = true
  if (s.audio.stopped && s.video.stopped) {
    s.directory = false
    s.status = "cancelled"
  }
}
cases("original/supervision/cancellation", {
  initial: job,
  steps: {
    resolve(s, { id, handle }: { id: Stage; handle: Handle }) {
      s[id][handle] = "running"
      return { _tag: "start", id, handle, directory: s.directory }
    },
    cancel(s) {
      s.status = "draining"
      for (const id of ["audio", "video"] as const) {
        const child = s[id]
        if (child.converter === "running") child.converter = "exited"
        if (child.writer === "running") child.writer = "flushing"
        drain(s, id)
      }
    },
    flush(s, id: Stage) {
      if (s[id].writer !== "flushing") return
      s[id].writer = "exited"
      drain(s, id)
    },
  },
}).runs(({ resolve, cancel, flush }) => {
  const partial = [
    resolve({ id: "audio", handle: "converter" }),
    resolve({ id: "audio", handle: "writer" }),
    resolve({ id: "video", handle: "converter" }),
  ] as const
  const writer = resolve({ id: "video", handle: "writer" })
  const finished = { converter: "exited", writer: "exited", stopped: true }
  const waiting = { converter: "exited", writer: "flushing", stopped: false }
  return {
    Drain: [
      [
        ...partial,
        writer,
        cancel(),
        flush("audio"),
        { audio: finished, video: waiting, directory: true, status: "draining" },
      ],
      [flush("video"), { video: finished, directory: false, status: "cancelled" }],
    ],
    Launch: [
      [...partial, cancel(), flush("audio"), { directory: false, status: "cancelled" }],
      [
        writer,
        {
          video: { converter: "exited", writer: "running", stopped: true },
          $outputs: [{ _tag: "start", id: "video", handle: "writer", directory: false }],
        },
      ],
    ],
    Stall: [
      [
        ...partial,
        writer,
        cancel(),
        flush("video"),
        { directory: true, status: "draining", audio: waiting },
      ],
    ],
  }
})

type Id = "A" | "B"
const ids = ["A", "B"] as const
function file() {
  return { bytes: 0, paused: false, handle: 1 as number | null, complete: false, requests: [0] }
}
function pauseFile(row: ReturnType<typeof file>) {
  row.paused = true
  return { _tag: "abort", handle: row.handle }
}
cases("original/supervision/downloads", {
  initial: { A: file(), B: file() },
  steps: {
    chunk(s, { id, bytes }: { id: Id; bytes: number }) {
      s[id].bytes += bytes
    },
    pause(s, id: Id) {
      return { id, ...pauseFile(s[id]) }
    },
    resume(s, id: Id) {
      const row = s[id]
      row.paused = false
      row.handle = row.requests.push(row.bytes)
      return { _tag: "request", id, handle: row.handle, offset: row.bytes }
    },
    complete(s, id: Id) {
      s[id].handle = null
      s[id].complete = s[id].bytes === 100
    },
    aborted(s, id: Id) {
      s[id].handle = null
      s[id].paused = true
    },
    pauseAll(s) {
      return ids.filter((id) => s[id].handle !== null).map((id) => ({ id, ...pauseFile(s[id]) }))
    },
  },
}).runs(({ chunk, pause, resume, complete, aborted, pauseAll }) => {
  const first = chunk({ id: "A", bytes: 40 })
  const done = { ...file(), bytes: 100, complete: true, handle: null }
  const paused = { ...file(), paused: true, handle: null }
  return {
    Resume: [
      [
        first,
        pause("A"),
        aborted("A"),
        chunk({ id: "B", bytes: 100 }),
        complete("B"),
        { A: { ...paused, bytes: 40 }, B: done, $outputs: [{ _tag: "abort", id: "A", handle: 1 }] },
      ],
      [
        resume("A"),
        chunk({ id: "A", bytes: 60 }),
        complete("A"),
        {
          A: { ...done, requests: [0, 40] },
          $outputs: [{ _tag: "request", id: "A", handle: 2, offset: 40 }],
        },
      ],
    ],
    Overlap: [
      [
        first,
        pause("A"),
        resume("A"),
        { A: { ...file(), bytes: 40, requests: [0, 40], handle: 2 } },
      ],
      [
        aborted("A"),
        pauseAll(),
        chunk({ id: "A", bytes: 10 }),
        {
          A: { ...paused, bytes: 50, requests: [0, 40] },
          $outputs: [{ _tag: "abort", id: "B", handle: 1 }],
        },
      ],
    ],
    All: [
      [
        pauseAll(),
        aborted("A"),
        aborted("B"),
        resume("B"),
        { A: paused, B: { ...file(), requests: [0, 0], handle: 2 } },
      ],
    ],
  }
})

function worker(file: string | null) {
  return { file, retried: false, stopping: false }
}
const library = {
  A: worker("a"),
  B: worker("b"),
  writable: true,
  backlog: [] as string[],
  skipped: [] as string[],
  saved: [] as string[],
}
function dispatch(s: typeof library) {
  if (!s.writable) return
  for (const id of ids) if (!s[id].file && s.backlog.length) s[id] = worker(s.backlog.shift()!)
}
cases("original/supervision/escalation", {
  initial: library,
  steps: {
    report(s, { id, result }: { id: Id; result: "temporary" | "invalid" | "full" | "ok" }) {
      const w = s[id]
      if (!w.file) return
      if (result === "temporary" && !w.retried) {
        w.retried = true
        return { _tag: "retry", file: w.file }
      }
      if (result === "full") {
        s.writable = false
        s[id] = worker(null)
        for (const other of ids) if (s[other].file) s[other].stopping = true
        return
      }
      if (result === "ok") s.saved.push(w.file)
      else s.skipped.push(w.file)
      s[id] = worker(null)
      dispatch(s)
      return
    },
    discover(s, file: string) {
      s.backlog.push(file)
      dispatch(s)
    },
    stopped(s, id: Id) {
      s[id] = worker(null)
    },
    resume(s) {
      s.writable = true
      dispatch(s)
    },
  },
}).runs(({ report, discover, stopped, resume }) => ({
  Local: [
    [
      report({ id: "A", result: "temporary" }),
      { $outputs: [{ _tag: "retry", file: "a" }] },
      report({ id: "B", result: "ok" }),
      report({ id: "A", result: "temporary" }),
      discover("c"),
      { saved: ["b"], skipped: ["a"], A: worker("c"), writable: true },
    ],
  ],
  Format: [
    [
      discover("c"),
      report({ id: "B", result: "invalid" }),
      { B: worker("c"), skipped: ["b"], $outputs: [] },
    ],
  ],
  Fatal: [
    [
      report({ id: "A", result: "full" }),
      discover("c"),
      { writable: false, A: worker(null), B: { ...worker("b"), stopping: true }, backlog: ["c"] },
    ],
    [stopped("B"), resume(), { writable: true, A: worker("c"), B: worker(null), backlog: [] }],
  ],
}))

function extension(process = 1) {
  return {
    enabled: true,
    process: process as number | null,
    crashes: 0,
    due: null as number | null,
    warning: false,
  }
}
cases("original/supervision/extensions", {
  initial: { A: extension(), B: extension(2), serial: 2, now: 0 },
  steps: {
    exit(s, { id, requested }: { id: Id; requested: boolean }) {
      const app = s[id]
      if (app.process === null) return
      app.process = null
      if (requested) return
      if (++app.crashes < 3) app.due = s.now + app.crashes
      else {
        app.enabled = false
        app.warning = true
      }
    },
    advance(s, now: number) {
      s.now = now
      for (const id of ids) {
        const app = s[id]
        if (app.due !== null && app.due <= now) {
          app.process = ++s.serial
          app.due = null
        }
      }
    },
    healthy(s, id: Id) {
      s[id].crashes = 0
    },
    disable(s, id: Id) {
      s[id].enabled = false
      if (s[id].process) return { _tag: "stop", id }
      return
    },
  },
}).runs(({ exit, advance, healthy, disable }) => {
  const crash = exit({ id: "A", requested: false })
  const disabled = { ...extension(), enabled: false, crashes: 1 }
  return {
    Budget: [
      [
        crash,
        advance(1),
        { A: { ...extension(3), crashes: 1 } },
        crash,
        { A: { ...extension(), crashes: 2, due: 3, process: null } },
        advance(3),
        { A: { ...extension(4), crashes: 2 } },
        crash,
        { A: { ...disabled, crashes: 3, warning: true, process: null }, B: extension(2) },
      ],
    ],
    Healthy: [
      [
        crash,
        advance(1),
        advance(61),
        healthy("A"),
        crash,
        { A: { ...extension(), process: null, due: 62, crashes: 1 } },
      ],
    ],
    Disable: [
      [crash, disable("A"), { A: { ...disabled, process: null, due: 1 } }],
      [advance(1), { A: { ...disabled, process: 3 } }],
    ],
  }
})

cases("original/supervision/handoff", {
  initial: {
    owner: "A" as Id,
    views: { A: true, B: false },
    process: "running",
    request: null as Id | null,
    output: { A: "", B: "" },
  },
  steps: {
    detach(s) {
      s.request = "B"
    },
    reply(s, accept: boolean) {
      if (!s.request) return
      if (accept) {
        s.owner = s.request
        s.views[s.owner] = true
        s.request = null
        return { _tag: "release", id: "A" }
      }
      s.request = null
      return
    },
    release(s, id: Id) {
      s.views[id] = false
    },
    output(s, text: string) {
      if (s.process === "running" && s.views[s.owner]) s.output[s.owner] += text
    },
    close(s, id: Id) {
      if (s.views[id]) s.process = "stopped"
      s.views[id] = false
    },
  },
}).runs(({ detach, reply, release, output, close }) => ({
  Move: [
    [
      detach(),
      reply(true),
      release("A"),
      close("A"),
      output("x"),
      { owner: "B", process: "running", output: { A: "", B: "x" } },
    ],
  ],
  Overlap: [
    [
      detach(),
      reply(true),
      output("x"),
      { views: { A: true, B: true }, output: { A: "", B: "x" } },
    ],
    [
      close("A"),
      output("y"),
      { owner: "B", process: "stopped", views: { A: false, B: true }, output: { A: "", B: "x" } },
    ],
  ],
  Refuse: [
    [
      detach(),
      reply(false),
      output("x"),
      { owner: "A", views: { A: true, B: false }, output: { A: "x", B: "" } },
    ],
  ],
}))

const stages = ["decoder", "transcriber", "formatter"] as const
type Process = (typeof stages)[number]
type Fragment = { seq: number; text: string }
cases("original/supervision/pipeline", {
  initial: {
    active: { decoder: 1, transcriber: 1, formatter: 1 },
    sequence: 1,
    queue: [] as Fragment[],
    last: 0,
    shown: [] as string[],
  },
  steps: {
    crash(s, id: Process) {
      const restart = stages.slice(stages.indexOf(id))
      if (id === "decoder") s.sequence = 1
      s.last = 0
      for (const stage of restart) s.active[stage]++
      return [
        ...restart
          .slice(1)
          .reverse()
          .map((stage) => ({ _tag: "stop", stage })),
        ...restart.map((stage) => ({ _tag: "start", stage })),
      ]
    },
    decode(s, text: string) {
      s.queue.push({ seq: s.sequence++, text })
    },
    pull(s) {
      const fragment = s.queue.shift()
      if (fragment && fragment.seq > s.last) {
        s.last = fragment.seq
        s.shown.push(fragment.text)
      }
    },
  },
}).runs(({ crash, decode, pull }) => ({
  Tail: [
    [
      decode("a"),
      crash("formatter"),
      { active: { decoder: 1, transcriber: 1, formatter: 2 }, queue: [{ text: "a", seq: 1 }] },
    ],
  ],
  Middle: [
    [
      decode("a"),
      crash("transcriber"),
      {
        active: { decoder: 1, transcriber: 2, formatter: 2 },
        sequence: 2,
        $outputs: [
          { _tag: "stop", stage: "formatter" },
          { _tag: "start", stage: "transcriber" },
          { _tag: "start", stage: "formatter" },
        ],
      },
    ],
  ],
  Head: [
    [
      decode("prefix0"),
      pull(),
      ...Array.from({ length: 6 }, (_, i) => [decode("prefix" + (i + 1)), pull()]).flat(),
      decode("old"),
      crash("decoder"),
      {
        queue: [{ text: "old", seq: 8 }],
        active: { decoder: 2, transcriber: 2, formatter: 2 },
        sequence: 1,
        $outputs: [
          { _tag: "stop", stage: "formatter" },
          { _tag: "stop", stage: "transcriber" },
          ...stages.map((stage) => ({ _tag: "start", stage })),
        ],
      },
    ],
    [
      pull(),
      { last: 8 },
      ...Array.from({ length: 9 }, (_, i) => [decode("new" + (i + 1)), pull()]).flat(),
      { shown: [...Array.from({ length: 7 }, (_, i) => "prefix" + i), "old", "new9"], last: 9 },
    ],
  ],
}))

cases("original/supervision/preview", {
  initial: {
    current: 1,
    candidates: new Set<number>(),
    building: false,
    error: null as number | null,
  },
  steps: {
    request(s, revision: number) {
      s.candidates.add(revision)
      s.building = true
      return { _tag: "launch" as const, revision }
    },
    ready(s, revision: number) {
      if (!s.candidates.delete(revision)) return
      const old = s.current
      s.current = revision
      s.building = false
      return [
        { _tag: "switch" as const, revision },
        { _tag: "stop" as const, revision: old },
      ]
    },
    fail(s, revision: number) {
      s.candidates.delete(revision)
      s.building = false
      s.error = revision
    },
    stop(s) {
      const running = [s.current, ...s.candidates]
      s.candidates.clear()
      return running.map((revision) => ({ _tag: "stop" as const, revision }))
    },
  },
}).runs(({ request, ready, fail }) => ({
  Warm: [
    [
      request(2),
      {
        current: 1,
        building: true,
        candidates: new Set([2]),
        $outputs: [{ _tag: "launch", revision: 2 }],
      },
    ],
    [
      ready(2),
      {
        current: 2,
        $outputs: [
          { _tag: "switch", revision: 2 },
          { _tag: "stop", revision: 1 },
        ],
      },
    ],
  ],
  Failure: [[request(2), fail(2), { error: 2, current: 1, candidates: new Set() }]],
  Overtake: [
    [request(2), request(3), ready(3), { current: 3, building: false, candidates: new Set([2]) }],
    [
      ready(2),
      {
        current: 2,
        $outputs: [
          { _tag: "switch", revision: 2 },
          { _tag: "stop", revision: 3 },
        ],
      },
    ],
  ],
}))

cases("original/supervision/printing", {
  initial: {
    window: "idle",
    remembered: null as number | null,
    jobs: {} as Record<number, number>,
    serial: 0,
    progress: [] as number[],
  },
  steps: {
    print(s) {
      s.remembered = ++s.serial
      s.jobs[s.serial] = 0
      s.window = "printing"
    },
    close(s) {
      s.window = "closed"
    },
    page(s, id: number) {
      const page = s.jobs[id]
      if (page === undefined) return
      s.jobs[id] = page + 1
      if (s.window !== "closed" && s.remembered === id) s.progress.push(page + 1)
    },
    finish(s, { id, result }: { id: number; result: "complete" | "failed" }) {
      if (s.jobs[id] === undefined) return
      if (s.window !== "closed" && s.remembered === id) {
        s.remembered = null
        s.window = result
      }
      delete s.jobs[id]
    },
    reopen(s) {
      s.window = s.remembered === null ? "idle" : "printing"
    },
    cancel(s) {
      if (s.remembered !== null) return { _tag: "cancel" as const, id: s.remembered }
      return
    },
  },
}).runs(({ print, close, page, finish, reopen, cancel }) => ({
  Open: [
    [
      print(),
      page(1),
      page(1),
      page(1),
      finish({ id: 1, result: "complete" }),
      { window: "complete", progress: [1, 2, 3], remembered: null, jobs: {} },
    ],
  ],
  Return: [
    [
      print(),
      close(),
      page(1),
      reopen(),
      page(1),
      { window: "printing", progress: [2], serial: 1, jobs: { 1: 2 } },
    ],
  ],
  Missed: [
    [
      print(),
      close(),
      finish({ id: 1, result: "complete" }),
      reopen(),
      { window: "printing", remembered: 1, jobs: {} },
    ],
    [
      cancel(),
      { window: "printing", remembered: 1, jobs: {}, $outputs: [{ _tag: "cancel", id: 1 }] },
    ],
  ],
}))

const workspace = {
  open: ["A", "B"] as Id[],
  preview: true,
  awaiting: [] as Id[],
  deadline: null as number | null,
  now: 0,
  exit: "running",
}
function ack(s: typeof workspace, id: Id) {
  s.open = s.open.filter((key) => key !== id)
  s.awaiting = s.awaiting.filter((key) => key !== id)
  if (s.deadline !== null && !s.awaiting.length) {
    s.deadline = null
    s.exit = "normal"
  }
}
cases("original/supervision/shutdown", {
  initial: workspace,
  steps: {
    quit(s) {
      s.awaiting = [...s.open]
      s.deadline = s.now + 10
      s.preview = false
    },
    choose(s, outcome: "saved" | "discard" | "stay" | "failed") {
      if (outcome === "saved" || outcome === "discard") ack(s, "A")
      else {
        s.deadline = null
        s.awaiting = []
      }
    },
    drained(s) {
      ack(s, "B")
    },
    advance(s, now: number) {
      s.now = now
      if (s.deadline === null || s.deadline > now) return
      s.exit = "forced"
      const remaining = s.open
      s.open = []
      return remaining.map((id) => ({ _tag: "terminate", id }))
    },
  },
}).runs(({ quit, choose, drained, advance }) => ({
  Clean: [
    [
      quit(),
      { preview: false, open: ["A", "B"] },
      choose("saved"),
      advance(7),
      drained(),
      { exit: "normal", awaiting: [], open: [] },
    ],
  ],
  Veto: [
    [
      quit(),
      drained(),
      choose("stay"),
      { exit: "running", open: ["A"], preview: false, deadline: null },
    ],
  ],
  Late: [[quit(), choose("stay"), drained(), { exit: "running", open: ["A"], deadline: null }]],
  Force: [
    [
      quit(),
      choose("discard"),
      advance(10),
      { exit: "forced", open: [], awaiting: ["B"], $outputs: [{ _tag: "terminate", id: "B" }] },
    ],
  ],
}))

const closeStream = (handle: number) => ({ _tag: "close" as const, handle })
cases("original/supervision/watchers", {
  initial: {
    visible: ["A", "B"],
    registry: { A: 1, B: 2 } as Record<string, number>,
    serial: 2,
    scores: {} as Record<string, number>,
    running: new Set([1, 2]),
  },
  steps: {
    cards(s, visible: string[]) {
      const outputs = s.visible.flatMap((game) => {
        const handle = s.registry[game]
        return !visible.includes(game) && handle !== undefined ? [closeStream(handle)] : []
      })
      for (const game of visible)
        if (!s.visible.includes(game)) {
          s.registry[game] = ++s.serial
          s.running.add(s.serial)
        }
      s.visible = visible
      return outputs
    },
    score(s, { game, score }: { game: string; handle: number; score: number }) {
      // A queued score can arrive after close. The handler ignores its handle.
      if (s.visible.includes(game)) s.scores[game] = score
    },
    closed(s, { game, handle }: { game: string; handle: number }) {
      s.running.delete(handle)
      delete s.registry[game]
    },
    leave(s) {
      s.visible = []
      return Object.values(s.registry).map(closeStream)
    },
  },
}).runs(({ cards, score, closed, leave }) => ({
  Change: [
    [
      cards(["A", "C"]),
      closed({ game: "B", handle: 2 }),
      score({ game: "B", handle: 2, score: 7 }),
      { registry: { A: 1, C: 3 }, scores: {}, serial: 3, $outputs: [closeStream(2)] },
    ],
  ],
  Rejoin: [
    [
      cards(["A"]),
      cards(["A", "B"]),
      { registry: { A: 1, B: 3 }, running: new Set([1, 2, 3]), $outputs: [closeStream(2)] },
    ],
    [
      closed({ game: "B", handle: 2 }),
      leave(),
      { running: new Set([1, 3]), $outputs: [closeStream(1)] },
    ],
  ],
  Late: [
    [
      cards(["A"]),
      cards(["A", "B"]),
      score({ game: "B", handle: 2, score: 7 }),
      { scores: { B: 7 } },
    ],
  ],
}))
