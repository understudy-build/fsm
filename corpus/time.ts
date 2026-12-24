import { suite } from "./suite.js"

export const { cases, examples } = suite()

cases("original/time/auction", {
  initial: { price: 100, leader: "", deadline: 60, shown: 60, enabled: true, timer: 60 },
  steps: {
    bid(s, { at, price, by }: { at: number; price: number; by: string }) {
      if (at >= s.deadline || price <= s.price) return { _tag: "reject", by }
      s.price = price
      s.leader = by
      s.deadline = Math.max(s.deadline, at + 10)
      return { _tag: "broadcast", by, price, deadline: s.deadline }
    },
    receive(s) {
      s.shown = s.deadline
    },
    tick(s, now: number) {
      if (now >= s.timer) s.enabled = false
    },
    reload(s, now: number) {
      s.timer = s.shown = s.deadline
      s.enabled = now < s.deadline
    },
  },
}).runs(({ bid, receive, tick, reload }) => ({
  Extend: [
    [bid({ at: 56, price: 110, by: "A" }), receive(), tick(60), { shown: 66, enabled: false }],
    [
      reload(61),
      { enabled: true },
      bid({ at: 64, price: 120, by: "B" }),
      { deadline: 74, leader: "B" },
    ],
  ],
  Tie: [
    [
      bid({ at: 20, price: 110, by: "A" }),
      bid({ at: 20, price: 110, by: "B" }),
      { leader: "A", price: 110 },
    ],
  ],
  Edge: [
    [
      bid({ at: 60, price: 110, by: "A" }),
      { enabled: true, $outputs: [{ _tag: "reject", by: "A" }] },
    ],
  ],
}))

cases("original/time/climate", {
  initial: { started: null as number | null, last: 0, reading: 0, stale: false },
  steps: {
    sample(s, { t, c }: { t: number; c: number }) {
      if (s.started === null && c >= 28) s.started = t
      else if (s.started !== null && t - s.started >= 60 && c <= 24) s.started = null
      s.last = t
      s.reading = c
      s.stale = false
    },
    check(s, t: number) {
      s.stale = t - s.last >= 90
    },
  },
}).runs(({ sample, check }) => ({
  Band: [
    [
      sample({ t: 0, c: 26 }),
      { started: null },
      sample({ t: 1, c: 28 }),
      sample({ t: 71, c: 26 }),
      { reading: 26, started: 1 },
    ],
  ],
  Minimum: [
    [sample({ t: 0, c: 28 }), sample({ t: 59, c: 23 }), check(70), { started: 0 }],
    [sample({ t: 70, c: 23 }), { started: null }],
  ],
  Silence: [
    [sample({ t: 0, c: 29 }), check(91), { stale: true, started: 0 }],
    [sample({ t: 91, c: 24 }), { started: null, stale: false }],
  ],
}))

cases("original/time/countdown", {
  initial: { display: 90, deadline: null as number | null },
  steps: {
    start(s, now: number) {
      s.deadline = now + s.display
    },
    tick(s, now: number) {
      if (s.deadline === null) return
      s.display = Math.max(0, Math.ceil(s.deadline - now))
      if (!s.display) {
        s.deadline = null
        return { _tag: "chime" }
      }
      return
    },
    pause(s) {
      s.deadline = null
    },
    reset(s) {
      s.deadline = null
      s.display = 90
    },
  },
}).runs(({ start, tick, pause, reset }) => ({
  Blocked: [[start(0), tick(35), { display: 55 }]],
  Pause: [[start(0), pause(), start(35), { deadline: 125, display: 90 }]],
  Clock: [[start(0), tick(120), tick(121), { display: 0, $outputs: [{ _tag: "chime" }] }]],
  Reset: [[start(0), reset(), tick(90), { display: 90, $outputs: [] }]],
}))

// Times are minutes from Friday midnight. All openings and confirmations occur on Friday.
const pickup = (minute: number) => (minute < 16 * 60 ? "Friday" : "Monday")
cases("original/time/cutoff", {
  initial: { suggestion: "", until: 0, enabled: false, assigned: "", receipt: "" },
  steps: {
    open(s, minute: number) {
      s.suggestion = pickup(minute)
    },
    reserve(s, minute: number) {
      s.until = minute + 10
      s.enabled = true
    },
    tick(s, minute: number) {
      if (minute >= s.until) s.enabled = false
    },
    confirm(s, minute: number) {
      if (!s.enabled) return
      if (minute >= s.until) {
        s.enabled = false
        s.until = 0
        return { _tag: "expired" }
      }
      s.assigned = pickup(minute)
      s.receipt = s.suggestion
      return
    },
  },
}).runs(({ open, reserve, confirm }) => ({
  Normal: [[open(940), reserve(940), confirm(945), { assigned: "Friday", receipt: "Friday" }]],
  Weekend: [[open(958), reserve(958), confirm(961), { assigned: "Monday", receipt: "Friday" }]],
  Late: [
    [
      open(900),
      reserve(900),
      { enabled: true },
      confirm(911),
      { until: 0, $outputs: [{ _tag: "expired" }] },
    ],
  ],
  Boundary: [[open(960), { suggestion: "Monday" }]],
}))

cases("original/time/heartbeat", {
  initial: { sequence: -1, value: "", last: 0, offline: false },
  steps: {
    frame(s, { at, seq, value }: { at: number; seq: number; value: string }) {
      s.last = at
      s.offline = false
      if (seq > s.sequence) {
        s.sequence = seq
        s.value = value
      }
    },
    check(s, t: number) {
      s.offline = t - s.last >= 15
    },
    reset(s) {
      s.sequence = -1
      s.value = ""
    },
  },
}).runs(({ frame, check, reset }) => {
  const old = frame({ at: 0, seq: 9, value: "old" })
  return {
    Silence: [[old, check(10), { offline: false }, check(15), { offline: true }]],
    Replay: [
      [
        old,
        ...Array.from({ length: 6 }, (_, i) => [
          frame({ at: 10 * (i + 1), seq: 9, value: "new" }),
          check(10 * (i + 1)),
        ]).flat(),
        { offline: false, value: "old", last: 60 },
      ],
    ],
    Restart: [
      [
        frame({ at: 0, seq: 90, value: "old" }),
        ...Array.from({ length: 6 }, (_, seq) => frame({ at: (seq + 1) * 5, seq, value: "new" })),
        { value: "old", offline: false },
      ],
      [reset(), frame({ at: 35, seq: 6, value: "new" }), { value: "new", sequence: 6 }],
    ],
  }
})

cases("original/time/wall-clock", {
  initial: { last: "" },
  steps: {
    minutes(s, { day, from, to }: { day: string; from: number; to: number }) {
      const out = []
      for (let m = from; m <= to; m++)
        if (m === 150 && s.last !== day) {
          out.push({ _tag: "ring" })
          s.last = day
        }
      return out
    },
    restart(s) {
      s.last = ""
    },
  },
}).runs(({ minutes, restart }) => {
  const first = minutes({ day: "fall", from: 120, to: 179 }),
    ring = { _tag: "ring" }
  return {
    Spring: [
      [
        minutes({ day: "spring", from: 0, to: 119 }),
        minutes({ day: "spring", from: 180, to: 1439 }),
        { $outputs: [] },
      ],
    ],
    Autumn: [[first, { $outputs: [ring] }, first, { $outputs: [] }]],
    Restart: [[first, restart(), first, { $outputs: [ring, ring] }]],
    Sleep: [
      [
        minutes({ day: "normal", from: 0, to: 149 }),
        minutes({ day: "normal", from: 151, to: 151 }),
        { $outputs: [] },
      ],
    ],
  }
})
