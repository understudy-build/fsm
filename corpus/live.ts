import { suite } from "./suite.js"

export const { cases, examples } = suite()

cases("live/call-controls", {
  initial: {
    bar: "live" as "live" | "held" | "transferring",
    selected: "",
    label: null as string | null,
    holds: [] as boolean[],
    errors: [] as string[],
  },
  steps: {
    hold(s) {
      if (s.bar !== "transferring") s.holds.push(s.bar === "live")
    },
    reply(s, success: boolean) {
      const value = s.holds.shift()
      if (!success) s.errors.push("hold")
      else if (s.bar !== "transferring") s.bar = value ? "held" : "live"
    },
    select(s, person: string) {
      s.selected = person
    },
    submit(s) {
      if (s.bar === "transferring") return
      return { _tag: "transfer", to: s.selected }
    },
    accepted(s) {
      s.label = s.selected
      s.bar = "transferring"
    },
    failure(s, reason: string) {
      s.label = null
      s.bar = "live"
      s.errors.push(reason)
    },
  },
}).runs(({ hold, reply, select, submit, accepted, failure }) => ({
  Repeat: [
    [hold(), hold(), { holds: [true, true], bar: "live" }],
    [reply(true), reply(false), { bar: "held", errors: ["hold"] }],
  ],
  Selection: [
    [select("A"), submit(), select("B"), { $outputs: [{ _tag: "transfer", to: "A" }] }],
    [accepted(), hold(), submit(), { label: "B", bar: "transferring", holds: [], $outputs: [] }],
    [failure("busy"), { bar: "live", label: null, errors: ["busy"] }],
  ],
}))

cases("live/listen", {
  initial: {
    session: "",
    active: null as string | null,
    phase: "idle" as "idle" | "reserving" | "confirm" | "calling" | "listening",
    replace: false,
    device: true,
    error: null as string | null,
  },
  steps: {
    service(s, active: string | null) {
      s.active = active
      if (active === s.session) s.phase = "listening"
    },
    device(s, ready: boolean) {
      s.device = ready
    },
    listen(s, session: string) {
      s.session = session
      s.replace = false
      s.phase = "reserving"
      return { _tag: "reserve", session, replace: false }
    },
    reserved(s, result: "ready" | "conflict" | "error") {
      if (result === "ready") {
        s.phase = "calling"
        if (s.device) return { _tag: "call", session: s.session }
      } else if (result === "conflict" && !s.replace) s.phase = "confirm"
      else {
        s.phase = "idle"
        s.error = result
      }
      return
    },
    confirm(s, replace: boolean) {
      s.phase = replace ? "reserving" : "idle"
      s.replace = replace
      if (replace) return { _tag: "reserve", session: s.session, replace }
      return
    },
    callError(s, reason: string) {
      s.phase = "idle"
      s.error = reason
    },
  },
}).runs(({ service, listen, device, reserved, confirm }) => {
  const conflict = [service("A"), listen("B"), reserved("conflict")] as const
  const reserve = { _tag: "reserve" as const, session: "B", replace: false }
  const call = { _tag: "call" as const, session: "B" }
  return {
    Switch: [
      [...conflict, { phase: "confirm", active: "A", $outputs: [reserve] }],
      [
        confirm(true),
        reserved("ready"),
        {
          phase: "calling",
          $outputs: [{ ...reserve, replace: true }, call],
        },
      ],
      [service("B"), { phase: "listening", active: "B" }],
    ],
    Cancel: [[...conflict, confirm(false), { phase: "idle", $outputs: [reserve] }]],
    Disconnect: [
      [
        listen("B"),
        reserved("ready"),
        service(null),
        { phase: "calling", active: null, $outputs: [reserve, call], error: null },
      ],
    ],
    Device: [
      [
        device(false),
        listen("B"),
        reserved("ready"),
        { phase: "calling", active: null, $outputs: [reserve], error: null },
      ],
    ],
  }
})

cases("live/sandbox", {
  initial: {
    testing: false,
    started: false,
    now: 0,
    deadline: null as number | null,
  },
  steps: {
    open(s) {
      s.testing = true
      s.deadline = s.now + 40000
      const due = s.deadline
      // The effect returns cancel(timer), executing cleanup immediately.
      s.deadline = null
      return [
        { _tag: "schedule", due },
        { _tag: "cancel", due },
      ]
    },
    ready(s) {
      s.started = true
    },
    advance(s, ms: number) {
      s.now += ms
      if (s.deadline !== null && s.now >= s.deadline && s.testing && !s.started) {
        s.deadline = null
        return { _tag: "error" }
      }
      return
    },
  },
}).runs(({ open, ready, advance }) => ({
  Ready: [
    [
      open(),
      {
        $outputs: [
          { _tag: "schedule", due: 40000 },
          { _tag: "cancel", due: 40000 },
        ],
        deadline: null,
      },
    ],
    [ready(), { started: true }],
  ],
  Silent: [
    [open(), { deadline: null }, advance(41000), { testing: true, started: false, $outputs: [] }],
    [ready(), { started: true }],
  ],
}))

const summary = () => ({
  text: "A",
  version: 7,
  loading: false,
  error: null as number | null,
  retryable: true,
})
cases("live/summary", {
  initial: {
    timed: summary(),
    plain: summary(),
    pending: 0,
    now: 0,
    clearAt: [] as number[],
  },
  steps: {
    request(s) {
      s.pending++
      for (const view of [s.timed, s.plain]) {
        view.error = null
        view.retryable = true
        view.loading = true
      }
    },
    settle(s, status: number) {
      s.pending--
      if (status < 400) return
      for (const view of [s.timed, s.plain]) {
        view.error = status
        view.retryable = status !== 403
        view.loading = false
      }
      if (s.timed.text) s.clearAt.push(s.now + 5000)
    },
    record(s, { text, version }: { text: string; version: number }) {
      for (const view of [s.timed, s.plain])
        if (view.version !== version)
          Object.assign(view, { version, text, error: null, retryable: true, loading: false })
    },
    advance(s, ms: number) {
      s.now += ms
      if (s.clearAt.some((t) => t <= s.now)) s.timed.error = null
      s.clearAt = s.clearAt.filter((t) => t > s.now)
    },
  },
}).runs(({ request, settle, record, advance }) => {
  const waiting = { ...summary(), loading: true }
  const delivered = { ...summary(), text: "B", version: 8 }
  const denied = { ...summary(), error: 403, retryable: false }
  return {
    Delivery: [
      [request(), settle(202), { pending: 0, plain: waiting, timed: waiting }],
      [record({ text: "B", version: 8 }), { plain: delivered, timed: delivered }],
    ],
    Replay: [
      [
        request(),
        settle(202),
        record({ text: "B", version: 7 }),
        { plain: waiting, timed: waiting },
      ],
      [advance(60000), { plain: waiting, timed: waiting }],
    ],
    Denied: [
      [request(), settle(403), { plain: denied, timed: denied }],
      [advance(5000), { plain: denied, timed: { ...denied, error: null } }],
    ],
  }
})
