import { suite } from "./suite.js"

export const { cases, examples } = suite()

const parcel = {
  status: "packed",
  carrier: "warehouse",
  pending: null as "intercept" | "void" | null,
  charged: true,
  stock: 0,
  failed: false,
}
function restock(s: typeof parcel) {
  s.charged = false
  s.stock++
  s.status = "cancelled"
  return { _tag: "refund" }
}
cases("original/compensation/dispatch", {
  initial: parcel,
  steps: {
    pickup(s) {
      s.carrier = "transit"
    },
    notify(s) {
      if (s.carrier === "transit") s.status = "dispatched"
    },
    cancel(s) {
      s.pending = s.status === "dispatched" ? "intercept" : "void"
      s.failed = false
      return { _tag: s.pending }
    },
    reply(s, accepted: boolean) {
      const action = s.pending
      s.pending = null
      if (!accepted) s.failed = true
      else if (action === "intercept") s.status = "returning"
      else if (action === "void") return restock(s)
      return
    },
    scan(s) {
      if (s.status === "returning") return restock(s)
      return
    },
  },
}).runs(({ pickup, notify, cancel, reply, scan }) => {
  const cancelled = { stock: 1, charged: false, status: "cancelled" }
  return {
    Packed: [
      [cancel(), reply(true), { ...cancelled, $outputs: [{ _tag: "void" }, { _tag: "refund" }] }],
    ],
    Transit: [
      [
        pickup(),
        notify(),
        cancel(),
        reply(true),
        { status: "returning", stock: 0, charged: true, $outputs: [{ _tag: "intercept" }] },
      ],
      [
        scan(),
        { ...cancelled, $outputs: [{ _tag: "refund" }] },
        scan(),
        { ...cancelled, $outputs: [] },
      ],
    ],
    Delayed: [
      [
        pickup(),
        cancel(),
        reply(false),
        { failed: true, stock: 0, charged: true, $outputs: [{ _tag: "void" }] },
      ],
      [notify(), cancel(), { pending: "intercept", $outputs: [{ _tag: "intercept" }] }],
    ],
  }
})

type Course = "A" | "B"
type Action = "register" | "grant" | "materials"
const student = {
  membership: false,
  registrations: new Set<Course>(),
  A: [] as Action[],
  B: [] as Action[],
}
function revoke(s: typeof student, course: Course) {
  const outputs: { _tag: string }[] = []
  for (const action of s[course].splice(0).reverse()) {
    if (action === "grant") {
      s.membership = false
      outputs.push({ _tag: "revoke" })
    }
    if (action === "register") {
      s.registrations.delete(course)
      outputs.push({ _tag: "remove" })
    }
  }
  return outputs
}
cases("original/compensation/enrollment", {
  initial: student,
  steps: {
    enroll(s, id: Course) {
      s.registrations.add(id)
      s[id].push("register")
    },
    grant(s, { id, accepted }: { id: Course; accepted: boolean }) {
      if (!accepted) return revoke(s, id)
      s.membership = true
      s[id].push("grant")
      return
    },
    materials(s, { id, accepted }: { id: Course; accepted: boolean }) {
      if (!accepted) return revoke(s, id)
      s[id].push("materials")
      return
    },
    read(s, id: Course) {
      return { _tag: "reader", open: s.registrations.has(id) && s.membership }
    },
  },
}).runs(({ enroll, grant, materials, read }) => {
  const access = (id: Course) => [enroll(id), grant({ id, accepted: true })] as const
  const completed = (id: Course) => [...access(id), materials({ id, accepted: true })] as const
  const reject = (id: Course) => materials({ id, accepted: false })
  const revoke = [{ _tag: "revoke" }, { _tag: "remove" }]
  const lost = (id: Course) => ({
    registrations: new Set([id]),
    membership: false,
    $outputs: [...revoke, { _tag: "reader", open: false }],
  })
  return {
    Fresh: [
      [
        ...access("B"),
        reject("B"),
        { membership: false, registrations: new Set(), $outputs: revoke },
      ],
    ],
    Existing: [[...completed("A"), ...access("B"), reject("B"), read("A"), lost("A")]],
    Earlier: [
      [
        ...completed("A"),
        enroll("B"),
        grant({ id: "B", accepted: false }),
        read("A"),
        {
          registrations: new Set(["A"]),
          membership: true,
          $outputs: [{ _tag: "remove" }, { _tag: "reader", open: true }],
        },
      ],
    ],
    Concurrent: [[...access("A"), ...completed("B"), reject("A"), read("B"), lost("B")]],
  }
})

const forward = ["reserve", "charge", "ship"] as const
type Service = (typeof forward)[number]
type Receipt = { service: Service; id: string }
type Request = { _tag: Service } | { _tag: "refund" | "release"; receipt: string }
type Phase = "forward" | "unwinding" | "blocked" | "fulfilled" | "cancelled"
const order = {
  phase: "forward" as Phase,
  confirmed: [] as Receipt[],
  pending: null as Request | null,
  stock: 1,
  charges: 0,
}
function request(s: typeof order): Request | undefined {
  s.pending = null
  if (s.phase === "forward") {
    const service = forward[s.confirmed.length]
    if (service) s.pending = { _tag: service }
    else s.phase = "fulfilled"
  } else if (s.phase === "unwinding") {
    const receipt = s.confirmed.at(-1)
    if (receipt)
      s.pending = { _tag: receipt.service === "charge" ? "refund" : "release", receipt: receipt.id }
    else s.phase = "cancelled"
  }
  return s.pending ?? undefined
}
cases("original/compensation/fulfillment", {
  initial: order,
  steps: {
    wake: request,
    accept(s, id: string) {
      const service = s.pending?._tag
      if (!service) return
      if (service === "refund" || service === "release") {
        s.confirmed.pop()
        if (service === "refund") s.charges--
        else s.stock++
      } else {
        s.confirmed.push({ service, id })
        if (service === "reserve") s.stock--
        if (service === "charge") s.charges++
      }
      s.pending = null
      if (s.confirmed.length === forward.length) s.phase = "fulfilled"
      if (s.phase === "unwinding" && !s.confirmed.length) s.phase = "cancelled"
    },
    refuse(s) {
      if (!s.pending) return
      s.pending = null
      s.phase = s.phase === "forward" ? "unwinding" : "blocked"
    },
    retry(s) {
      if (s.phase !== "blocked") return
      s.phase = "unwinding"
      return request(s)
    },
  },
}).runs(({ wake, accept, refuse, retry }) => {
  const held = [wake(), accept("H"), wake()] as const
  const paid = [...held, accept("C"), wake()] as const
  const refund = { _tag: "refund" as const, receipt: "C" }
  const release = { _tag: "release" as const, receipt: "H" }
  const cancelled = { phase: "cancelled", confirmed: [], stock: 1, charges: 0 } as const
  return {
    Delivered: [
      [
        ...paid,
        accept("S"),
        {
          phase: "fulfilled",
          stock: 0,
          charges: 1,
          $outputs: [{ _tag: "reserve" }, { _tag: "charge" }, { _tag: "ship" }],
        },
      ],
    ],
    Decline: [
      [
        ...held,
        refuse(),
        wake(),
        accept("released"),
        { ...cancelled, $outputs: [{ _tag: "reserve" }, { _tag: "charge" }, release] },
      ],
    ],
    Restart: [
      [...paid, refuse(), { phase: "unwinding" }, wake(), { $outputs: [refund] }],
      [
        accept("refunded"),
        wake(),
        { confirmed: [{ service: "reserve", id: "H" }], $outputs: [release] },
        accept("released"),
        cancelled,
      ],
    ],
    Blocked: [
      [
        ...paid,
        refuse(),
        wake(),
        refuse(),
        { phase: "blocked", stock: 0, charges: 1 },
        retry(),
        accept("refunded"),
        wake(),
        accept("released"),
        { ...cancelled, $outputs: [refund, release] },
      ],
    ],
  }
})

type Provider = "train" | "hotel" | "rental"
const trip = {
  cancelled: false,
  booked: {} as Partial<Record<Provider, string>>,
  cancelling: [] as string[],
}
function cancelTrip(s: typeof trip) {
  if (s.cancelled) return []
  s.cancelled = true
  s.cancelling = Object.values(s.booked)
  return s.cancelling.map((reference) => ({ _tag: "cancel", reference }))
}
cases("original/compensation/itinerary", {
  initial: trip,
  steps: {
    result(s, { provider, reference }: { provider: Provider; reference: string | null }) {
      if (!reference) return cancelTrip(s)
      s.booked[provider] = reference
      if (!s.cancelled) return { _tag: "show", reference }
      return
    },
    cancel: cancelTrip,
    cancelled(s, reference: string) {
      s.cancelling = s.cancelling.filter((ref) => ref !== reference)
      for (const provider of Object.keys(s.booked) as Provider[]) {
        if (s.booked[provider] === reference) delete s.booked[provider]
      }
    },
    view(s) {
      return { _tag: s.cancelled ? (s.cancelling.length ? "waiting" : "cancelled") : "active" }
    },
  },
}).runs(({ result, cancel, cancelled, view }) => {
  const train = result({ provider: "train", reference: "T" })
  const rental = result({ provider: "rental", reference: "R" })
  const hotel = result({ provider: "hotel", reference: "H" })
  const done = { _tag: "cancelled" as const }
  return {
    Early: [
      [cancel(), train, view(), { booked: { train: "T" }, cancelling: [], $outputs: [done] }],
    ],
    Mixed: [
      [
        train,
        result({ provider: "hotel", reference: null }),
        rental,
        {
          cancelling: ["T"],
          $outputs: [
            { _tag: "show", reference: "T" },
            { _tag: "cancel", reference: "T" },
          ],
        },
      ],
      [cancelled("T"), view(), { booked: { rental: "R" }, cancelling: [], $outputs: [done] }],
    ],
    Late: [
      [
        train,
        hotel,
        rental,
        cancel(),
        { cancelling: ["T", "H", "R"] },
        cancelled("R"),
        cancelled("H"),
        view(),
        { cancelling: ["T"], $outputs: [{ _tag: "waiting" }] },
        cancelled("T"),
        view(),
        { cancelling: [], booked: {}, $outputs: [done] },
      ],
    ],
  }
})

type Session = "A" | "B"
cases("original/compensation/points", {
  initial: {
    balance: 100,
    held: {} as Partial<Record<Session, { before: number; amount: number }>>,
    purchases: {} as Partial<Record<Session, number>>,
  },
  steps: {
    redeem(s, { id, amount }: { id: Session; amount: number }) {
      if (amount > s.balance) return { _tag: "insufficient" }
      s.held[id] = { before: s.balance, amount }
      s.balance -= amount
      return
    },
    finish(s, { id, success }: { id: Session; success: boolean }) {
      const attempt = s.held[id]
      if (!attempt) return
      if (success) s.purchases[id] = attempt.amount
      else s.balance = attempt.before
      delete s.held[id]
    },
    reward(s, points: number) {
      s.balance += points
    },
  },
}).runs(({ redeem, finish, reward }) => {
  const a = redeem({ id: "A", amount: 30 }),
    b = redeem({ id: "B", amount: 20 })
  const fail = finish({ id: "A", success: false })
  return {
    Single: [[a, { balance: 70 }, fail, { balance: 100 }]],
    Reward: [[a, { balance: 70 }, reward(10), { balance: 80 }, fail, { balance: 100 }]],
    Two: [
      [
        a,
        b,
        finish({ id: "B", success: true }),
        { balance: 50 },
        fail,
        { balance: 100, purchases: { B: 20 } },
      ],
    ],
    Reverse: [
      [
        a,
        b,
        fail,
        { balance: 100 },
        finish({ id: "B", success: false }),
        { balance: 70, purchases: {}, held: {} },
      ],
    ],
  }
})

cases("original/compensation/review", {
  initial: {
    balance: 0,
    task: "pending",
    deadline: 30,
    automatic: "pending",
    manual: false,
  },
  steps: {
    advance(s, now: number) {
      if (now >= s.deadline && s.task === "pending") s.task = "open"
    },
    settle(s, accepted: boolean) {
      if (s.automatic !== "pending") return
      s.automatic = accepted ? "paid" : "rejected"
      if (accepted) s.balance += 60
    },
    notify(s) {
      if (s.automatic === "paid") s.task = "resolved"
      else if (s.automatic === "rejected" && s.task !== "resolved") s.task = "open"
    },
    credit(s) {
      if (s.task !== "open") return
      s.manual = true
      return { _tag: "credit" as const, amount: 60 }
    },
    reply(s, accepted: boolean) {
      if (!s.manual) return
      s.manual = false
      if (accepted) {
        s.balance += 60
        s.task = "resolved"
      }
    },
  },
}).runs(({ advance, settle, notify, credit, reply }) => ({
  Quick: [[advance(10), settle(true), notify(), advance(30), { balance: 60, task: "resolved" }]],
  Failed: [
    [
      settle(false),
      notify(),
      credit(),
      reply(false),
      { task: "open", balance: 0 },
      credit(),
      reply(true),
      { balance: 60, task: "resolved" },
    ],
  ],
  Delayed: [
    [settle(true), advance(30), credit(), reply(true), { balance: 120, task: "resolved" }],
    [notify(), { balance: 120, task: "resolved" }],
  ],
  Race: [
    [
      advance(31),
      credit(),
      settle(true),
      notify(),
      { balance: 60, task: "resolved", manual: true },
      reply(true),
      { balance: 120, task: "resolved" },
    ],
  ],
}))
