import { suite } from "./suite.js"

export const { cases, examples } = suite()

const pages = [1, 2, 3]
cases("original/coordination/barrier", {
  initial: { received: 0, pages: [] as number[], failed: [] as number[], closed: false },
  steps: {
    page(s, n: number) {
      if (s.closed) return
      if (!s.pages.includes(n)) s.pages.push(n)
      if (++s.received === pages.length) {
        s.closed = true
        return { _tag: "packet", pages: s.pages.sort() }
      }
      return
    },
    fail(s, n: number) {
      if (!s.closed) s.failed.push(n)
    },
    deadline(s) {
      if (!s.closed) {
        s.closed = true
        return {
          _tag: "partial",
          pages: s.pages.sort(),
          missing: pages.filter((n) => !s.pages.includes(n)),
        }
      }
      return
    },
  },
}).runs(({ page, fail, deadline }) => ({
  Order: [[page(3), page(1), page(2), { $outputs: [{ _tag: "packet", pages }] }]],
  Duplicate: [
    [page(1), page(1), page(2), { received: 3, $outputs: [{ _tag: "packet", pages: [1, 2] }] }],
    [page(3), { pages: [1, 2], $outputs: [] }],
  ],
  Timeout: [
    [
      page(2),
      page(3),
      fail(1),
      deadline(),
      { $outputs: [{ _tag: "partial", pages: [2, 3], missing: [1] }] },
    ],
  ],
  Tie: [
    [
      page(1),
      page(2),
      deadline(),
      page(3),
      { closed: true, $outputs: [{ _tag: "partial", pages: [1, 2], missing: [3] }] },
    ],
  ],
}))

type Claim = { worker: string; at: number }
cases("original/coordination/lease", {
  initial: { owner: "", expires: 0, done: false, published: [] as string[] },
  steps: {
    claim(s, { worker, at }: Claim) {
      if (!s.done && at >= s.expires) {
        s.owner = worker
        s.expires = at + 30
        return { _tag: "render", worker }
      }
      return
    },
    renew(s, { worker, at }: Claim) {
      if (s.owner === worker) s.expires = at + 30
    },
    publish(s, worker: string) {
      s.published.push(worker)
    },
    mark(s, worker: string) {
      if (s.owner === worker) s.done = true
    },
  },
}).runs(({ claim, renew, publish, mark }) => {
  const start = claim({ worker: "A", at: 0 })
  return {
    Renew: [
      [
        start,
        renew({ worker: "A", at: 10 }),
        renew({ worker: "A", at: 20 }),
        claim({ worker: "B", at: 30 }),
        { owner: "A", expires: 50, $outputs: [{ _tag: "render", worker: "A" }] },
      ],
    ],
    Stall: [
      [
        start,
        claim({ worker: "B", at: 30 }),
        publish("B"),
        mark("B"),
        { done: true, published: ["B"] },
      ],
      [publish("A"), mark("A"), { published: ["B", "A"], owner: "B" }],
    ],
    Crash: [
      [
        start,
        publish("A"),
        claim({ worker: "B", at: 31 }),
        { owner: "B", published: ["A"], done: false },
      ],
    ],
  }
})

type Job = { id: string; slots: number }
const pool = {
  free: 4,
  waiting: [] as Job[],
  running: {} as Record<string, number>,
  cancelled: [] as string[],
}
function drain(s: typeof pool) {
  const starts = []
  while (s.waiting[0] && s.waiting[0].slots <= s.free) {
    const { id, slots } = s.waiting.shift()!
    s.running[id] = slots
    s.free -= slots
    starts.push({ _tag: "start", id } as const)
  }
  return starts
}
cases("original/coordination/pool", {
  initial: pool,
  steps: {
    submit(s, job: Job) {
      s.waiting.push(job)
      return drain(s)
    },
    cancel(s, id: string) {
      if (s.running[id]) {
        s.cancelled.push(id)
        return { _tag: "stop", id }
      }
      s.waiting = s.waiting.filter((j) => j.id !== id)
      return
    },
    settle(s, id: string) {
      if (!s.running[id]) return
      s.free += s.running[id]
      delete s.running[id]
      return [...(s.cancelled.includes(id) ? [] : [{ _tag: "result", id }]), ...drain(s)]
    },
  },
}).runs(({ submit, cancel, settle }) => {
  const b = { id: "B", slots: 2 },
    c = { id: "C", slots: 1 },
    d = { id: "D", slots: 2 }
  return {
    Block: [
      [submit({ id: "A", slots: 3 }), submit(b), submit(c), { free: 1, running: { A: 3 } }],
      [cancel("B"), { waiting: [c], $outputs: [] }],
      [submit(d), { running: { A: 3, C: 1 }, waiting: [d] }],
    ],
    Stop: [
      [
        submit({ id: "A", slots: 4 }),
        submit(b),
        cancel("A"),
        {
          free: 0,
          waiting: [b],
          $outputs: [
            { _tag: "start", id: "A" },
            { _tag: "stop", id: "A" },
          ],
        },
      ],
      [settle("A"), settle("A"), { free: 2, $outputs: [{ _tag: "start", id: "B" }] }],
    ],
    Oversize: [
      [
        submit({ id: "A", slots: 5 }),
        submit({ id: "B", slots: 1 }),
        { free: 4, running: {}, $outputs: [] },
      ],
    ],
  }
})

type Request = "create" | "releaseA" | "releaseB"
cases("original/coordination/replace", {
  initial: {
    held: ["A"],
    active: "A",
    provisional: "",
    phase: "create" as Request | "failed" | "published" | "review",
  },
  steps: {
    commit(s, request: Request) {
      if (request === "create") s.held.push("B")
      else s.held = s.held.filter((id) => request !== "release" + id)
    },
    reply(s, { request, ok }: { request: Request; ok: boolean }) {
      if (s.phase !== request) return
      switch (request) {
        case "create":
          if (ok) s.provisional = "B"
          s.phase = ok ? "releaseA" : "failed"
          break
        case "releaseA":
          if (ok) {
            s.active = s.provisional
            s.provisional = ""
          }
          s.phase = ok ? "published" : "releaseB"
          break
        case "releaseB":
          if (ok) s.provisional = ""
          s.phase = ok ? "failed" : "review"
          break
      }
    },
  },
}).runs(({ commit, reply }) => {
  const accepted = (request: Request) => [commit(request), reply({ request, ok: true })] as const
  const fail = (request: Request) => reply({ request, ok: false })
  return {
    Happy: [
      [
        ...accepted("create"),
        ...accepted("releaseA"),
        { active: "B", held: ["B"], phase: "published" },
      ],
    ],
    Rejected: [
      [
        ...accepted("create"),
        fail("releaseA"),
        ...accepted("releaseB"),
        { active: "A", phase: "failed", held: ["A"] },
      ],
    ],
    Ambiguous: [
      [
        ...accepted("create"),
        commit("releaseA"),
        fail("releaseA"),
        ...accepted("releaseB"),
        { active: "A", phase: "failed", held: [] },
      ],
    ],
    Orphan: [
      [
        commit("create"),
        fail("create"),
        reply({ request: "create", ok: true }),
        { phase: "failed", held: ["A", "B"], provisional: "" },
      ],
    ],
    Review: [
      [
        ...accepted("create"),
        fail("releaseA"),
        fail("releaseB"),
        { active: "A", provisional: "B", phase: "review" },
      ],
    ],
  }
})

cases("original/coordination/retry-window", {
  initial: { failures: [] as number[], until: 0, probe: false },
  steps: {
    call(s, now: number) {
      if (now < s.until || s.probe) return { _tag: "refused" }
      s.probe = !!s.until
      return { _tag: "request" }
    },
    success(s) {
      s.until = 0
      s.probe = false
      s.failures = []
    },
    fail(s, now: number) {
      s.failures = s.failures.filter((t) => now - t < 10).concat(now)
      if (s.probe || s.failures.length >= 3) s.until = now + 20
      s.probe = false
    },
  },
}).runs(({ call, success, fail }) => {
  const trip = [call(0), fail(0), call(4), fail(4), call(9), fail(9)] as const
  const request = { _tag: "request" as const },
    refused = { _tag: "refused" as const }
  return {
    Trip: [
      [...trip, call(28), { $outputs: [request, request, request, refused] }],
      [call(29), call(29), fail(30), { $outputs: [request, refused], until: 50 }],
    ],
    Boundary: [
      [
        call(0),
        fail(0),
        call(5),
        fail(5),
        call(10),
        fail(10),
        call(10),
        { failures: [5, 10], $outputs: [request, request, request, request] },
      ],
    ],
    Old: [[call(0), ...trip, success(), { until: 0 }, call(10), { $outputs: [request] }]],
  }
})

cases("original/coordination/stream", {
  initial: { queue: [] as string[], paused: false, ended: false, closed: false },
  steps: {
    frame(s, id: string) {
      s.queue.push(id)
      if (s.queue.length >= 4 && !s.paused) {
        s.paused = true
        return { _tag: "pause" }
      }
      if (s.queue.length === 1) return { _tag: "write", id }
      return
    },
    written(s) {
      s.queue.shift()
      const out = []
      if (s.paused && s.queue.length <= 1) {
        s.paused = false
        out.push({ _tag: "resume" })
      }
      if (s.queue.length) out.push({ _tag: "write", id: s.queue[0] })
      else if (s.ended) s.closed = true
      return out
    },
    end(s) {
      s.ended = true
      s.closed = !s.queue.length
    },
    reject() {
      return { _tag: "error" }
    },
  },
}).runs(({ frame, written, end, reject }) => {
  const write = (id: string) => ({ _tag: "write", id })
  return {
    Pressure: [
      [
        frame("A"),
        frame("B"),
        frame("C"),
        frame("D"),
        frame("E"),
        { queue: ["A", "B", "C", "D", "E"], $outputs: [write("A"), { _tag: "pause" }] },
      ],
      [
        written(),
        written(),
        written(),
        { paused: true, $outputs: [write("B"), write("C"), write("D")] },
        written(),
        { paused: false, $outputs: [{ _tag: "resume" }, write("E")] },
      ],
    ],
    Finish: [
      [
        frame("A"),
        frame("B"),
        end(),
        { closed: false },
        written(),
        { closed: false, $outputs: [write("B")] },
        written(),
        { queue: [], closed: true },
      ],
    ],
    Broken: [
      [
        frame("A"),
        frame("B"),
        reject(),
        end(),
        { queue: ["A", "B"], closed: false, $outputs: [write("A"), { _tag: "error" }] },
      ],
    ],
  }
})
