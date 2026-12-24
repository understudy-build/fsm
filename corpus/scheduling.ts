import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Session = "A" | "B"
const rooms = {
  held: {} as Record<string, Session>,
  since: {} as Partial<Record<Session, number>>,
  cancelled: [] as Session[],
  restart: {} as Partial<Record<Session, number>>,
  running: [] as Session[],
}
function release(s: typeof rooms, id: Session) {
  for (const [room, owner] of Object.entries(s.held)) if (owner === id) delete s.held[room]
  delete s.since[id]
  delete s.restart[id]
  s.running = s.running.filter((x) => x !== id)
}
cases("original/scheduling/deadlock", {
  initial: rooms,
  steps: {
    request(s, { id, at }: { id: Session; at: number }) {
      if (s.cancelled.includes(id) || at < (s.restart[id] ?? 0)) return
      const order = id === "A" ? ["sound", "projection"] : ["projection", "sound"]
      const room = order.find((room) => s.held[room] !== id)
      if (!room) return
      if (s.held[room]) {
        s.since[id] ??= at
        return
      }
      s.held[room] = id
      if (order.every((room) => s.held[room] === id)) {
        s.running.push(id)
        delete s.since[id]
      }
    },
    expire(s, at: number) {
      for (const id of ["A", "B"] as const)
        if (at - (s.since[id] ?? Infinity) >= 10) {
          release(s, id)
          s.restart[id] = at + 1
        }
    },
    finish: release,
    cancel(s, id: Session) {
      release(s, id)
      s.cancelled.push(id)
    },
  },
}).runs(({ request, expire, finish, cancel }) => {
  const a = (at: number) => request({ id: "A", at }),
    b = (at: number) => request({ id: "B", at })
  const cycle = [a(0), b(0), a(0), b(0)] as const
  const blocked = { held: { sound: "A", projection: "B" }, running: [] } as const
  return {
    Serial: [[a(0), a(0), b(0), b(1), finish("A"), b(2), b(2), { running: ["B"] }]],
    Cycle: [
      [...cycle, blocked],
      [expire(10), { held: {}, restart: { A: 11, B: 11 } }, a(11), b(11), a(11), b(11), blocked],
    ],
    Break: [
      [
        ...cycle,
        a(1),
        b(1),
        a(2),
        b(2),
        cancel("B"),
        a(3),
        { running: ["A"], since: {}, cancelled: ["B"] },
      ],
    ],
  }
})

cases("original/scheduling/elevator", {
  initial: { floor: 3, direction: 1, inside: [7], hall: [] as number[], stops: [] as number[] },
  steps: {
    call(s, signedFloor: number) {
      if (!s.hall.includes(signedFloor)) s.hall.push(signedFloor)
    },
    inside(s, floor: number) {
      s.inside.push(floor)
    },
    ride(s, count: number) {
      for (let i = 0; i < count; i++) {
        const pending = () => s.inside.concat(s.hall.map(Math.abs))
        if (!pending().length) return
        if (!pending().some((n) => (n - s.floor) * s.direction > 0)) s.direction *= -1
        s.floor += s.direction
        const inside = s.inside.includes(s.floor)
        s.inside = s.inside.filter((n) => n !== s.floor)
        const matching = s.hall.includes(s.direction * s.floor)
        if (matching) s.hall = s.hall.filter((n) => n !== s.direction * s.floor)
        const turn =
          !pending().some((n) => (n - s.floor) * s.direction > 0) &&
          s.hall.includes(-s.direction * s.floor)
        if (turn) {
          s.direction *= -1
          s.hall = s.hall.filter((n) => n !== s.direction * s.floor)
        }
        if (inside || matching || turn) s.stops.push(s.floor)
      }
    },
  },
}).runs(({ call, inside, ride }) => ({
  Opposite: [[call(-5), ride(6), { direction: -1, stops: [7, 5] }]],
  Pickup: [
    [
      call(5),
      call(5),
      call(-5),
      ride(2),
      { stops: [5], hall: [-5] },
      ride(4),
      { stops: [5, 7, 5], hall: [] },
    ],
  ],
  Extend: [[call(-5), ride(3), inside(9), ride(7), { stops: [7, 9, 5] }]],
  Turn: [[call(-8), ride(5), { stops: [7, 8], floor: 8, direction: -1, hall: [] }]],
}))

cases("original/scheduling/handoff", {
  initial: { borrower: "A", reserved: "", waiting: ["B", "C"], cancelled: [] as string[] },
  steps: {
    release(s) {
      if (s.borrower) {
        s.borrower = ""
        s.reserved = s.waiting.shift() ?? ""
      }
    },
    cancel(s, id: string) {
      s.cancelled.push(id)
      s.waiting = s.waiting.filter((w) => w !== id)
    },
    deliver(s) {
      if (!s.cancelled.includes(s.reserved)) {
        s.borrower = s.reserved
        s.reserved = ""
      }
    },
    enqueue(s, id: string) {
      if (s.borrower || s.reserved) s.waiting.push(id)
      else s.borrower = id
    },
  },
}).runs(({ release, cancel, deliver, enqueue }) => ({
  Normal: [[release(), deliver(), { borrower: "B" }, release(), { reserved: "C" }]],
  Early: [[cancel("B"), release(), deliver(), { borrower: "C" }]],
  Gap: [
    [release(), cancel("B"), { waiting: ["C"], reserved: "B" }],
    [deliver(), enqueue("D"), { reserved: "B", borrower: "", waiting: ["C", "D"] }],
  ],
}))

cases("original/scheduling/inversion", {
  initial: {
    remaining: 2,
    export: "idle" as "idle" | "waiting" | "done",
    previews: 0,
    done: 0,
    time: 0,
  },
  steps: {
    submit(s) {
      s.export = "waiting"
    },
    preview(s, n: number) {
      s.previews += n
    },
    run(s, { slices, arrivals = 0 }: { slices: number; arrivals?: number }) {
      const outputs = []
      for (let i = 0; i < slices; i++) {
        s.previews += arrivals
        s.time++
        if (s.export === "waiting" && !s.remaining) {
          s.export = "done"
          outputs.push({ _tag: "export", at: s.time })
        } else if (s.previews) {
          s.previews--
          s.done++
        } else if (s.remaining) s.remaining--
      }
      return outputs
    },
  },
}).runs(({ submit, preview, run }) => ({
  Alone: [[submit(), run({ slices: 3 }), { $outputs: [{ _tag: "export", at: 3 }] }]],
  Burst: [
    [
      submit(),
      preview(3),
      run({ slices: 3 }),
      { done: 3, remaining: 2 },
      run({ slices: 3 }),
      { $outputs: [{ _tag: "export", at: 6 }] },
    ],
  ],
  Stream: [
    [submit(), run({ slices: 10, arrivals: 1 }), { remaining: 2, done: 10, export: "waiting" }],
    [
      run({ slices: 2 }),
      { time: 12, remaining: 0 },
      run({ slices: 1 }),
      { $outputs: [{ _tag: "export", at: 13 }] },
    ],
  ],
}))

cases("original/scheduling/preemption", {
  initial: { printed: ["A1"], ack: 1, resume: 0, current: "A2", pause: false },
  steps: {
    urgent(s) {
      s.resume = s.ack + 1
      s.pause = true
    },
    paused(s) {
      s.current = "B1"
      s.pause = false
    },
    print(s) {
      if (!s.current) return
      s.printed.push(s.current)
      if (s.current === "B1") {
        s.current = "A" + s.resume
        return
      }
      s.ack = Number(s.current.slice(1))
      s.current = !s.pause && s.ack < 4 ? "A" + (s.ack + 1) : ""
    },
  },
}).runs(({ urgent, paused, print }) => ({
  Discard: [[urgent(), paused(), print(), { printed: ["A1", "B1"], current: "A2" }]],
  Late: [
    [urgent(), print(), { ack: 2, resume: 2 }],
    [paused(), print(), print(), { printed: ["A1", "A2", "B1", "A2"] }],
  ],
  Earlier: [
    [
      print(),
      urgent(),
      paused(),
      print(),
      { resume: 3, current: "A3", printed: ["A1", "A2", "B1"] },
    ],
  ],
}))

const quota = {
  tokens: 3,
  charged: [] as string[],
  waiting: [] as string[],
  started: [] as string[],
}
function admit(s: typeof quota, id: string) {
  const key = id[0]!
  if (!s.tokens) {
    s.waiting.push(id)
    return
  }
  s.tokens--
  if (s.charged.includes(key)) {
    s.waiting.push(id)
    return
  }
  s.charged.push(key)
  s.started.push(id)
}
cases("original/scheduling/quotas", {
  initial: quota,
  steps: {
    submit: admit,
    cancel(s, id: string) {
      s.waiting = s.waiting.filter((w) => w !== id)
    },
    refill(s) {
      s.tokens = 3
      s.charged = []
      for (const id of s.waiting.splice(0)) admit(s, id)
    },
  },
}).runs(({ submit, cancel, refill }) => ({
  Spread: [[submit("A1"), submit("B1"), submit("C1"), { started: ["A1", "B1", "C1"] }]],
  Burst: [
    [
      submit("A1"),
      submit("A2"),
      submit("A3"),
      submit("B1"),
      { started: ["A1"], charged: ["A"], tokens: 0 },
    ],
    [refill(), { started: ["A1", "A2", "B1"], waiting: ["A3"] }],
  ],
  Cancel: [
    [
      submit("A1"),
      submit("A2"),
      submit("B1"),
      cancel("A2"),
      submit("C1"),
      { started: ["A1", "B1"], waiting: ["C1"] },
    ],
  ],
}))
