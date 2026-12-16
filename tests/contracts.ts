import { search as city } from "../examples/city.js"
import { player } from "../examples/player.js"
import { socket } from "../examples/socket.js"
import { store } from "../examples/socket-store.js"
import { z } from "zod"
import * as v from "valibot"
import { simulate, explore } from "../src/verify.js"
import { editor as composed } from "../examples/editor.js"
import { checkout } from "../examples/checkout.js"
import { account } from "../examples/account.js"
import { paymentMachine } from "../examples/payment.js"
import { search, searchBox } from "../examples/search.js"
import {
  match,
  group,
  nest,
  history,
  join,
  child,
  task,
  after,
  actor,
  emit,
  refuse,
  machine,
  state,
  watch,
  schema,
  to,
  stay,
  skip,
  type Cases,
  type Input,
} from "../src/index.js"
const light = machine({ initial: "off", states: { off: { turnOn: "on" }, on: { turnOff: "off" } } })
// @ts-expect-error a known event on the wrong source must not widen the source
light.step(light.initial, "turnOff")
// @ts-expect-error missing initial row
machine({ initial: "unknown", states: { off: {} } })
type S = Cases<{ idle: void; active: { id: number } }>
type E = Cases<{ start: { id: number }; stop: void }>
const define = machine<{ state: S; event: E }>()
// @ts-expect-error missing state
define({ initial: "idle", states: { idle: {} } })
// @ts-expect-error extra state
define({ initial: "idle", states: { idle: {}, active: {}, done: {} } })
// @ts-expect-error extra event with another valid key
define({ initial: "idle", states: { idle: { start: "idle", typo: "idle" }, active: {} } })
// @ts-expect-error missing destination field
define({ initial: "idle", states: { idle: { start: "active" }, active: {} } })
define({
  initial: "idle",
  // @ts-expect-error wrong destination type
  states: { idle: { start: to("active", () => ({ id: "oops" })) }, active: {} },
})
// @ts-expect-error last choice must decide
define({ initial: "idle", states: { idle: { start: [to("active", () => skip)] }, active: {} } })
define({
  initial: "idle",
  // @ts-expect-error accessing the wrong state field
  states: { idle: { start: to("active", (s) => ({ id: s.id })) }, active: {} },
})
// @ts-expect-error event requires id
const bad: Input<E> = "start"
void bad

const box = searchBox(
  async () => [],
  () => {},
)
box.attempt({ _tag: "search", query: "rivers" })
// @ts-expect-error machine-wide untyped send is not exposed on Actor
box.send({ _tag: "search", query: "rivers" })
// @ts-expect-error a stale network reply cannot be forged via the public actor
box.attempt({ _tag: "fetch.done", value: [] })
// @ts-expect-error search carries a payload
box.attempt("search")
// @ts-expect-error an actor must consume every output and bind tasks
actor(search)
// @ts-expect-error unknown watch binding rejected
actor(light, { watch: { missing: () => {} } })
// @ts-expect-error unknown task binding rejected
actor(light, { tasks: { missing: async () => {} } })
// @ts-expect-error override must carry destination fields
actor(search, { initial: { _tag: "loading" }, onOutput: () => {}, tasks: { fetch: async () => [] } })
const payment = machine<{ state: S; event: E; output: { _tag: "notify" }; reason: "blocked" }>()
payment({
  initial: "idle",
  // @ts-expect-error wrong output
  states: { idle: { start: to("idle", () => emit({}, { _tag: "bad" })) }, active: {} },
})
payment({
  initial: "idle",
  // @ts-expect-error wrong refusal reason
  states: { idle: { start: to("idle", () => refuse("unknown")) }, active: {} },
})
const watchedSearch = machine(
  { _tag: "loading", query: "" },
  {
    loading: state<{ query: string }>()({
      feed: watch<"done">()({ match: { done: "ready" } }),
    }),
    ready: {},
  },
)
actor(watchedSearch, {
  watch: {
    feed: ({ query }, { push }) => {
      query.trim()
      // @ts-expect-error only declared match arms can be pushed
      push("retry")
    },
  },
})
const current = box.get()
// @ts-expect-error union sources must handle the event in every possible state
search.step(current, "cancel")
// @ts-expect-error bare state cannot skip required fields
search.step("loading", "cancel")
// @ts-expect-error incomplete rendering
match(current, { idle: () => "idle" })
// @ts-expect-error mismatched render tag
match(current, { idle: () => 0, loading: () => 0, ready: () => 0, failed: () => 0, unknown: () => 0 })

define({
  initial: "idle",
  // @ts-expect-error a mapper must return fields synchronously, including for empty states
  states: { idle: { start: to("idle", async () => ({})) }, active: {} },
})
define({
  initial: "idle",
  // @ts-expect-error the destination owns id only
  states: { idle: { start: to("active", () => ({ id: 42, typo: "!" })) }, active: {} },
})
define({
  initial: "idle",
  // @ts-expect-error an unconditional target cannot precede a fallback
  states: { idle: { start: ["idle", "idle"] }, active: {} },
})
// @ts-expect-error an internal event must be handled somewhere in the table
define({ initial: "idle", internal: ["stop"], states: { idle: {}, active: {} } })

const optionalRow: { stop?: "idle" } = {}
const optional = define({ initial: "idle", states: { idle: optionalRow, active: {} } })
// @ts-expect-error an optional row entry cannot guarantee a strict result
optional.step("idle", "stop")

// @ts-expect-error a pure method is available only in the current row
light.next.turnOff()
// @ts-expect-error a no-payload method takes no arguments
light.next.turnOn({})
// @ts-expect-error search carries a query
search.next.search()
// @ts-expect-error callers cannot override the tag selected by a method
search.next.search({ _tag: "cancel", query: "river" })
define({
  initial: "idle",
  // @ts-expect-error staying in active requires its complete fields
  states: { idle: {}, active: { stop: stay(() => ({})) } },
})
define({
  initial: "idle",
  // @ts-expect-error an update cannot add fields to idle
  states: { idle: { start: stay(() => ({ id: 42 })) }, active: {} },
})

const load = box.at("loading")
// @ts-expect-error a visit exposes no private replies
load?.["fetch.done"]({ value: [] })
// @ts-expect-error the call requires data even for a live handle
load?.search()
// @ts-expect-error only loading can cancel
box.at("idle")?.cancel()
// @ts-expect-error watch does not accept onUnsubscribe
machine("off", { off: { feed: watch({ onUnsubscribe: "finish" }) } })

const identify = machine<{
  state: Cases<{ start: void; done: void }>
  event: { _tag: "choose"; id: number } | { _tag: "choose"; name: string }
}>()({ initial: "start", states: { start: { choose: "done" }, done: {} } })
identify.next.choose({ id: 3 })
identify.next.choose({ name: "three" })
// @ts-expect-error a union of required payloads still requires one payload
identify.next.choose()

// @ts-expect-error an object cannot identify a long-lived keyed watch
machine("off", { off: { feed: watch()(() => [{}], {}) } })
const keyedLight = machine("off", {
  off: { feed: watch<"tick">()((s: { _tag: "off" }) => [s._tag], { each: "on" }) },
  on: {},
})
actor(keyedLight, {
  watch: {
    feed(id, { push }) {
      const key: "off" = id
      // @ts-expect-error watch push value must match declared stream type
      push("blink")
      void key
    },
  },
})

const service = machine<{
  state: Cases<{ active: { n: number } }>
  event: Cases<{ read: void; clear: void; receive: { n: number } }>
}>()({
  initial: { _tag: "active", n: 1 },
  internal: ["receive"],
  states: {
    active: {
      read: stay(({ n }) => emit({ n }, { _tag: "request", n })),
      clear: stay(() => emit({ n: 0 }, [{ _tag: "clear" }, { _tag: "done" }])),
      receive: stay((_, { n }) => emit({ n }, { _tag: "update", count: n })),
    },
  },
})
// @ts-expect-error output handling is mandatory
actor(service)
// @ts-expect-error each emitted output needs a handler
actor(service, { onOutput: {} })
const client = actor(service, {
  onOutput: {
    request: ({ n }) => n.toFixed(),
    clear: () => {},
    done: () => {},
    update: ({ count }) => count.toFixed(),
  },
})
// @ts-expect-error a tag inferred directly from an inline return remains a literal
const badOutput: import("../src/index.js").OutputOf<typeof service> = { _tag: "bad" }
void badOutput

// @ts-expect-error the worker owns the response
client.attempt({ _tag: "receive", n: 1 })
// @ts-expect-error private methods cannot be captured
client.at("active")?.receive({ n: 1 })
// @ts-expect-error observers must send events to edit committed data
client.get().n = 4

const lookup = define({
  initial: "idle",
  states: {
    idle: { start: to("active", (_, { id }) => ({ id })) },
    active: {
      stop: "idle",
      refresh: task<number>()({ done: to("active", (_, n) => ({ id: n + 1 })), fail: "idle" }),
    },
  },
})
const worker = actor(lookup, { tasks: { refresh: async ({ id }) => id } })
worker.attempt("stop")
lookup.step({ _tag: "active", id: 2 }, { _tag: "refresh.done", value: 5 }).state.id.toFixed()
// @ts-expect-error completion is private to the actor
worker.attempt({ _tag: "refresh.done", value: 2 })
// @ts-expect-error failure is private to the actor
worker.at("active")?.["refresh.fail"]({ error: "offline" })
// @ts-expect-error pure replay needs the task result
lookup.step({ _tag: "active", id: 2 }, "refresh.done")
// @ts-expect-error the implementation is mandatory
actor(lookup)
// @ts-expect-error the dictionary must bind every task
actor(lookup, { tasks: {} })
// @ts-expect-error supplying unrelated options cannot skip task binding
actor(lookup, { onError: () => {} })
// @ts-expect-error the promise must return the declared value
actor(lookup, { tasks: { refresh: async () => "wrong" } })
// @ts-expect-error every task defines a failure edge
task({ done: "idle" })
define({
  initial: "idle",
  states: {
    idle: {},
    // @ts-expect-error task result has an excess field on the destination
    active: { load: task<number>()({ done: to("idle", (_, id) => ({ id })), fail: "idle" }) },
  },
})
define({
  initial: "idle",
  // @ts-expect-error timers require all destination fields
  states: { idle: { deadline: after(5, "active") }, active: {} },
})
const charge = task<"paid" | "challenged">()
// @ts-expect-error a new response needs an explicit branch
charge({ match: { paid: "idle" }, fail: "idle" })
define({
  initial: "idle",
  states: {
    idle: {},
    active: {
      // @ts-expect-error response names must belong to the result type
      charge: charge({ match: { paid: "idle", challenged: "idle", typo: "idle" }, fail: "idle" }),
    },
  },
})
define({
  initial: "idle",
  states: {
    idle: {},
    // @ts-expect-error unknown exceptions must be narrowed before reading fields
    active: { charge: charge({ done: "idle", fail: to("active", (_, error) => ({ id: error.id })) }) },
  },
})
const toast = machine({
  initial: "hidden",
  states: { hidden: { show: "visible" }, visible: { hide: after(1000, "hidden") } },
})
toast.next.show().next["hide.after"]()
// @ts-expect-error the timer belongs to the machine
actor(toast).attempt("hide.after")
// @ts-expect-error a timer cannot reference a missing state
machine("hidden", { hidden: { hide: after(100, "missing") } })
const expiry = after(10, { key: (s: { id: string }) => s.id.toLowerCase(), next: "done" })
// @ts-expect-error a fieldless state cannot host a timer keyed by id
machine("idle", { idle: { timeout: expiry }, done: {} })
machine("idle", {
  // @ts-expect-error inline selectors also require a compatible source
  idle: { timeout: after(10, { key: (s: { id: string }) => s.id, next: "done" }) },
  done: {},
})
const timed = machine(
  { _tag: "busy", id: "A", count: 0 },
  {
    busy: state<{ id: string; count: number }>()({
      timeout: expiry,
      refresh: after(2, { key: ({ count }) => count.toFixed(), next: "done" }),
    }),
    done: {},
  },
)
const expired: "done" = timed.next["timeout.after"]().state._tag
void expired
const { refresh } = state<{ id: string }>()({
  refresh: task({ key: ({ id }) => id.toLowerCase(), done: "idle", fail: "idle" }),
})
// @ts-expect-error the state also owns the task selector
machine("idle", { idle: { refresh } })
const accountRun = simulate(account)
accountRun.job("permissions").resolve(["read"])
// @ts-expect-error a profile cannot be delivered to the permissions service
accountRun.job("permissions").resolve({ name: "Ada" })
// @ts-expect-error a timer is not an injected service
accountRun.job("hint")
// @ts-expect-error every task has an independent required binding
actor(account, { tasks: { profile: async () => ({ name: "Ada" }) } })
// @ts-expect-error an internal timer cannot be sent by public callers
accountRun.send("deadline.after")
const rehearsal = simulate(paymentMachine)
rehearsal.job("pay").resolve("paid")
// @ts-expect-error task names, not state names
rehearsal.job("paying")
// @ts-expect-error a redirect carries a URL
rehearsal.job("confirm").resolve({ _tag: "redirect" })
// @ts-expect-error private replies cannot be forged through simulation
rehearsal.send({ _tag: "pay.done", value: "paid" })
// @ts-expect-error a public payment on idle does not expose a pay action on paying
rehearsal.get().pay()
const live = actor(paymentMachine, {
  tasks: { pay: async () => "paid", confirm: async () => ({ _tag: "paid" }) },
  onOutput: () => {},
})
// @ts-expect-error service and public event sharing a name cannot leak into each other's rows
live.at("paying")?.pay({ invoice: "I" })
// @ts-expect-error exploration must sample the service's result type
explore(lookup, { events: [], tasks: { refresh: [{ value: "no" }] }, invariants: {} })
const ordinary = machine<{
  state: Cases<{ idle: void }>
  event: Cases<{ "idle.done": { value: number; source: string }; task: void; after: void }>
}>()({
  initial: "idle",
  states: { idle: { "idle.done": "idle", task: "idle", after: "idle" } },
})
ordinary.next.task().next.after().next["idle.done"]({ value: 3, source: "user" })
// @ts-expect-error a domain event with a .done suffix still requires all of its own fields
ordinary.next["idle.done"]({ value: 3 })

const name = state(({ name }: { name: string }) => ({ name }))
const id = state(({ id }: { id: number }) => ({ id }))
const names = machine("idle", { idle: { select: "chosen" }, chosen: name({ reset: "idle" }) })
names.next.select({ name: "A" }).next.reset()
// @ts-expect-error input follows its destination
names.next.select()
// @ts-expect-error wrong input
actor(names).at("idle")?.select({ name: false })
// @ts-expect-error a state carrying data cannot be the initial bare tag
machine("chosen", { idle: { select: "chosen" }, chosen: name({}) })
// @ts-expect-error a public event has a single contract across the graph
machine("idle", { idle: { select: "chosen" }, chosen: name({ select: "other" }), other: id({}) })
// @ts-expect-error a deadline cannot carry a field the source lacks
machine("idle", { idle: { deadline: after(5, "chosen") }, chosen: name({}) })
// @ts-expect-error typo on an incoming edge
machine("idle", { idle: { select: "chosn" }, chosen: name({}) })
// @ts-expect-error a mapper must return destination fields
machine("idle", { idle: { select: to("chosen", () => ({})) }, chosen: name({}) })
// @ts-expect-error extra mapper fields cannot be silently retained
machine("idle", { idle: { select: to("chosen", () => ({ name: "a", extra: 2 })) }, chosen: name({}) })
// @ts-expect-error deadlines cannot collide with public events
machine("idle", { idle: { expire: after(5, "idle"), "expire.after": "idle" } })
// @ts-expect-error the discriminant cannot be declared as data
state<{ _tag: string }>()
machine("idle", {
  idle: { select: "chosen" },
  chosen: state<{ id: number }>().pick(["id"])({}),
}).next.select({
  id: 1,
})
const submit = task<"ok" | "denied">()
const submitter = machine("idle", {
  idle: { submit: "busy" },
  busy: id({ send: submit({ input: "id", match: { ok: "idle", denied: "idle" }, fail: "idle" }) }),
})
actor(submitter, { tasks: { send: async (n) => (n > 0 ? "ok" : "denied") } })
// @ts-expect-error the input selector takes the id alone
actor(submitter, { tasks: { send: async ({ id }) => (id ? "ok" : "denied") } })
// @ts-expect-error a new result must be handled before the service can return it
actor(submitter, { tasks: { send: async () => "unknown" } })
// @ts-expect-error the request must have a worker
actor(submitter)
// @ts-expect-error public calls cannot settle a request
actor(submitter, { tasks: { send: async () => "ok" } }).attempt({ _tag: "send.done", value: "ok" })
// @ts-expect-error the request must cover denied too
id({ send: submit({ input: "id", match: { ok: "idle" }, fail: "idle" }) })
// @ts-expect-error only state fields can supply a task input
id({ send: submit({ input: "missing", match: { ok: "idle", denied: "idle" }, fail: "idle" }) })
// @ts-expect-error a deadline needs a destination
after(10)
// @ts-expect-error task options must be known
machine("idle", { idle: { run: task({ done: "idle", fail: "idle", typo: "idle" }) } })
// @ts-expect-error duplicate service names would make ownership ambiguous
machine("a", { a: { run: task({ done: "b", fail: "a" }) }, b: { run: task({ done: "b", fail: "a" }) } })
type Draft = { draft: string }
const draft = state(({ draft }: Draft) => ({ draft }))
const writing = state<{ current: string; queued?: string }>()
const save = draft.to("saving", ({ draft }) => ({ current: draft.trim() }))
const editor = machine("idle", {
  idle: { edit: "editing" },
  editing: draft({ debounce: after(100, save) }),
  saving: writing({
    edit: stay(({ current }, { draft }: Draft) => ({ current, queued: draft.trim() })),
  }),
  failed: draft({ retry: save }),
})
const pending = editor.next.edit({ draft: "A" }).next["debounce.after"]()
pending.next.edit({ draft: "" })
editor.step({ _tag: "failed", draft: "" }, "retry").state.current.toUpperCase()
// @ts-expect-error stay still requires an edit payload
pending.next.edit()
// @ts-expect-error the live method requires the same text as pure replay
actor(editor).at("saving")?.edit({ draft: false })
// @ts-expect-error extracted transitions cannot read fields of another shape
draft.to("saving", ({ current }) => ({ current }))
// @ts-expect-error a transition bound to the draft cannot run on an unrelated source
machine("idle", { idle: { save }, saving: writing({}) })
const emptySave = draft.to("saving", () => ({}))
// @ts-expect-error the destination still requires current
machine("idle", { idle: {}, editing: draft({ save: emptySave }), saving: writing({}) })
const wrongEdit = draft({ edit: stay(({ draft }, { id }: { id: number }) => ({ draft: draft + id })) })
// @ts-expect-error a queued edit cannot redefine the public edit payload
machine("idle", { idle: { edit: "editing" }, editing: wrongEdit })

const choosing = group({ first: { next: "second" }, second: {} }, { cancel: "closed" })
const wizard = machine("first", { ...choosing.states, closed: {} })
wizard.next.next().next.cancel()
// @ts-expect-error a group's defaults do not leak to unrelated states
wizard.next.cancel().next.cancel()
// @ts-expect-error the machine validates inherited destinations
machine("first", { ...choosing.states })
// shared work in a group is allowed when all members share the same declaration
group({ first: {}, second: {} }, { deadline: after(5, "first") })
// @ts-expect-error empty groups have no lifetime
group({})

const answer = state(({ amount }: { amount: number }) => ({ amount }))
const dialog = machine("asking", {
  asking: { yes: "accepted", no: "declined" },
  accepted: answer({}),
  declined: {},
})
const order = machine("open", {
  open: {
    prompt: child(dialog, { done: { accepted: "paid", declined: "closed" } }),
    cancel: "closed",
  },
  paid: answer({}),
  closed: {},
})
const owner = actor(order)
owner.children.prompt?.at("asking")?.yes({ amount: 1 })
// @ts-expect-error child action payloads stay typed
owner.children.prompt?.at("asking")?.yes({ amount: "one" })
// @ts-expect-error a borrowed child cannot outlive or stop its owner
owner.children.prompt?.stop()
// @ts-expect-error unknown child state
child(dialog, { done: { absent: "closed" } })
// @ts-expect-error a done route only sees fields on its own child exit state
child(dialog, { done: { declined: to("paid", (_, { amount }) => ({ amount })) } })
// @ts-expect-error payment still requires its services and output handlers
actor(machine("open", { open: { pay: child(paymentMachine) } }))

const keyedOrder = machine("open", {
  open: { siblings: child(dialog).each(() => [1, 2] as const) },
})
const keyedOwner = actor(keyedOrder, {
  children: { siblings: { initial: (id) => ({ _tag: "accepted", amount: id }) } },
})
keyedOwner.children.siblings?.get(1)?.attempt("no")
// @ts-expect-error ChildRef does not expose untyped machine-wide send
keyedOwner.children.siblings?.get(1)?.send("no")
// @ts-expect-error a numeric child needs a numeric key
keyedOwner.children.siblings?.get("1")
// @ts-expect-error the initial state is missing the amount
actor(keyedOrder, { children: { siblings: { initial: () => ({ _tag: "accepted" }) } } })
// @ts-expect-error a group also requires a state builder to receive its row
group({ accepted: answer })
// @ts-expect-error an array is not an event table
group({ accepted: [] })

const invoice = machine("idle", {
  idle: { buy: "review" },
  review: answer({
    dialog: child(dialog, { done: { accepted: "paid" } }),
  }),
  paid: answer({}),
})
actor(invoice, {
  children: {
    dialog: {
      initial: ({ amount }) => ({ _tag: "accepted", amount }),
    },
  },
})

// @ts-expect-error a projector cannot override a state's discriminant
state((input: { _tag: string }) => input)
// @ts-expect-error an actor must reject a misspelled watch alongside a valid watch
actor(watchedSearch, { watch: { feed() {}, missing() {} } })

type Caption = { caption?: string }
const blank = machine("idle", {
  idle: { edit: "draft" },
  draft: state<Caption>().pick(["caption"])({}),
})
blank.next.edit()
actor(blank).at("idle")?.edit()
blank.next.edit({ caption: "draft" })
actor(blank).at("idle")?.edit({ caption: "draft" })
actor(blank).attempt({ _tag: "edit", caption: "draft" })
const caption = state((fields: Caption) =>
  fields.caption === undefined ? {} : { caption: fields.caption },
)
const projected = machine("idle", { idle: { edit: "draft" }, draft: caption({}) })
projected.next.edit()
projected.next.edit({ caption: "keep me" }).state.caption?.trim()
actor(projected).at("idle")?.edit({ caption: "keep me" })
// @ts-expect-error a projected caption still has to be text
projected.next.edit({ caption: 42 })
const annotated = machine<{
  state: Cases<{ idle: void; draft: Caption }>
  event: Cases<{ edit: Caption }>
}>()({
  initial: "idle",
  states: { idle: { edit: "draft" }, draft: {} },
})
annotated.next.edit({ caption: "explicit contract" })

const price = schema(
  z.strictObject({ raw: z.string() }).transform(({ raw }) => ({ cents: Number(raw) })),
)
export const billing = machine("idle", {
  idle: { open: "ready" },
  ready: price({
    repeat: stay(({ cents }) => ({ raw: String(cents) })),
    pay: task({ input: "cents", done: "paid", fail: "idle" }),
  }),
  paid: schema(v.object({ cents: v.number() }))({}),
})
billing.next.open({ raw: "25" }).next.repeat().state.cents.toFixed()
actor(billing, {
  tasks: {
    pay: async (cents) => {
      cents.toFixed()
    },
  },
})
  .at("idle")
  ?.open({ raw: "4" })
// @ts-expect-error actions consume schema inputs, not stored values
billing.next.open({ cents: 25 })
// @ts-expect-error required schema inputs cannot be omitted
billing.next.open()
// @ts-expect-error the simulator checks the same payload
simulate(billing).send({ _tag: "open", raw: 3 })
// @ts-expect-error a mapper supplies the input to the transform
machine("idle", { idle: { open: to("ready", () => ({ cents: 25 })) }, ready: price({}) })
// @ts-expect-error a timer can only forward fields available on its source
machine("idle", { idle: { timeout: after(2, "ready") }, ready: price({}) })
// @ts-expect-error the FSM owns the discriminant
schema(z.object({ _tag: z.string() }))
// @ts-expect-error a transform cannot replace the discriminant either
schema(z.object({ id: z.string() }).transform(() => ({ _tag: "bad" })))
// @ts-expect-error a state needs object input fields
schema(z.string().transform((id) => ({ id })))
schema(
  // @ts-expect-error schema outputs must be state fields
  v.pipe(
    v.object({ id: v.string() }),
    v.transform(({ id }) => id),
  ),
)
// @ts-expect-error a list cannot supply named state fields
schema(v.array(v.string()))

const passthrough = schema(z.looseObject({ id: z.string() }))
const imports = machine("idle", {
  idle: { load: "loaded" },
  loaded: passthrough({ clear: "cleared" }),
  cleared: schema(z.object({}))({}),
})
imports.next.load({ id: "abc", extra: true }).next.clear()
// @ts-expect-error an index signature cannot erase required inputs
imports.next.load({ extra: true })
// @ts-expect-error a mapper also needs to supply every named field
machine("idle", { idle: { load: to("loaded", () => ({ extra: true })) }, loaded: passthrough({}) })
// @ts-expect-error open objects still cannot declare the machine tag
schema(z.looseObject({ _tag: z.unknown() }))

const explicit = machine<{
  state: Cases<{ idle: void; ready: { cents: number } }>
  event: Cases<{ open: { raw: string }; cancel: void }>
}>()
explicit({ initial: "idle", states: { idle: { open: "ready" }, ready: price({ cancel: "idle" }) } })
explicit({
  initial: "idle",
  states: { idle: { open: to("ready", (_, { raw }) => ({ raw })) }, ready: price({ cancel: "idle" }) },
})
explicit({
  initial: "idle",
  // @ts-expect-error the schema input must be available on the declared event
  states: { idle: { open: "ready" }, ready: schema(z.object({ cents: z.number() }))({}) },
})
explicit({
  initial: "idle",
  // @ts-expect-error the schema output must match the declared state
  states: { idle: { open: "ready" }, ready: schema(z.object({ raw: z.string() }))({}) },
})

// @ts-expect-error the draft needs a save service
actor(composed)
// @ts-expect-error the children option is required even with other options
actor(composed, { maxSteps: 10 })
// @ts-expect-error the draft has no other service
actor(composed, { children: { draft: { tasks: { other: async () => {} } } } })
const screen = actor(composed, { children: { draft: { tasks: { save: async () => {} } } } }).start()
// @ts-expect-error the child is absent outside its group
screen.children.draft.get()
// @ts-expect-error child names are not parent events
screen.at("writing")?.draft()
// @ts-expect-error child activities stay private
screen.children.draft?.attempt("save.done")
const app = actor(checkout).start()
// @ts-expect-error child completions are private
app.attempt("approval.done.approved")
// @ts-expect-error even the full payload cannot forge a completion
app.attempt({ _tag: "approval.done.approved", amount: 5 })
// @ts-expect-error the approval payload requires a number
app.children.approval?.at("asking")?.approve({ amount: "5" })
// @ts-expect-error the parent has no approve action
app.at("review")?.approve({ amount: 42 })
// @ts-expect-error the child has no start method
app.children.approval?.start()
// @ts-expect-error the parent cannot dispatch a child name
app.attempt("approval")
// @ts-expect-error private completions are absent from visit actions
app.at("review")?.["approval.done.approved"]({ amount: 1 })
machine("review", {
  // @ts-expect-error closed has no amount to supply to the parent
  review: { check: child(checkout, { done: { closed: "paid" } }) },
  paid: answer({}),
})
machine("review", {
  // @ts-expect-error fields cannot enter a required destination without a projector
  review: { check: child(checkout, { done: { paid: "paid" } }) },
  paid: state<{ amount: number }>()({}),
})
machine("review", {
  // @ts-expect-error the child supplies a number, not a string
  review: { check: child(checkout, { done: { paid: "paid" } }) },
  paid: state(({ amount }: { amount: string }) => ({ amount }))({}),
})
const paymentParent = machine("open", { open: { payment: child(paymentMachine) } })
actor(paymentParent, {
  children: {
    // @ts-expect-error a child that emits still requires output handlers
    payment: { tasks: { pay: async () => "paid", confirm: async () => ({ _tag: "paid" }) } },
  },
})
// @ts-expect-error a private completion target must be a parent row
machine("review", { review: { check: child(checkout, { done: { paid: "typo" } }) } })
const route = checkout.next["approval.done.approved"]({ amount: 10 })
route.state.amount.toFixed()
// @ts-expect-error a pure replay must supply the child's completion payload
checkout.next["approval.done.approved"]()
// @ts-expect-error a second, misspelled child cannot hide alongside draft
actor(composed, { children: { draft: { tasks: { save: async () => {} } }, typo: {} } })
// @ts-expect-error the child needs a void task
actor(composed, { children: { draft: { tasks: { save: async () => 1 } } } })
actor(composed, {
  children: {
    draft: {
      tasks: {
        save: async ({ current }, { signal }) => {
          current.trim()
          signal.throwIfAborted()
          // @ts-expect-error current is a string
          current.toFixed()
        },
      },
    },
  },
})

// @ts-expect-error a misspelling beside a valid child task is still an error
actor(composed, { children: { draft: { tasks: { save: async () => {}, typo: async () => {} } } } })
declare const destination: "paid" | "receipt"
machine("review", {
  // @ts-expect-error every possible destination must accept the completed state
  review: { check: child(checkout, { done: { paid: destination } }) },
  paid: answer({}),
  receipt: state(({ id }: { id: string }) => ({ id }))({}),
})

const nestedEditor = machine("open", { open: { editor: child(composed) } })
// @ts-expect-error the grandchild needs a save service
actor(nestedEditor)
actor(nestedEditor, {
  children: {
    editor: {
      children: {
        draft: {
          tasks: {
            save: async ({ current }) => {
              current.trim()
            },
          },
        },
      },
    },
  },
})
// @ts-expect-error use the parent's children, declarations have no slot lookup
child(light).get(screen)
// @ts-expect-error initial belongs on actor/useMachine children options, not on child()
child(light, { initial: { _tag: "on" } })
machine("one", {
  // @ts-expect-error one name cannot describe different child machines
  one: { worker: child(light), go: "two" },
  // @ts-expect-error a different machine could hide a required service
  two: { worker: child(paymentMachine) },
})
machine("one", {
  // @ts-expect-error one name cannot have different completion targets
  one: { worker: child(light, { done: { on: "one" } }) },
  // @ts-expect-error the second row must share the same declaration
  two: { worker: child(light, { done: { on: "two" } }) },
})
const reviewOrder = machine<{
  state: Cases<{ review: void; paid: { amount: number } }>
  event: Cases<{ reset: void }>
}>()
reviewOrder({
  initial: "review",
  states: {
    review: { order: child(checkout, { done: { paid: "paid" } }) },
    paid: answer({ reset: "review" }),
  },
})
reviewOrder({
  initial: "review",
  states: {
    // @ts-expect-error closed cannot supply amount
    review: { order: child(checkout, { done: { closed: "paid" } }) },
    paid: answer({ reset: "review" }),
  },
})
reviewOrder({
  initial: "review",
  states: {
    // @ts-expect-error the target must belong to the contract
    review: { order: child(checkout, { done: { paid: "missing" } }) },
    paid: answer({ reset: "review" }),
  },
})
reviewOrder({
  initial: "review",
  states: {
    // @ts-expect-error the explicit contract also rejects conflicting child models
    review: { order: child(light) },
    // @ts-expect-error the child conflicts with the review row
    paid: answer({ reset: "review", order: child(paymentMachine) }),
  },
})
const printer = machine("ready", { ready: { print: stay(() => emit({}, { _tag: "print" })) } })
const desk = machine("open", { open: { printer: child(printer) } })
const handlers = { print: () => {}, typo: () => {} }
// @ts-expect-error an output handler must name an output
actor(printer, { onOutput: handlers })
// @ts-expect-error child output handlers are checked too
actor(desk, { children: { printer: { onOutput: handlers } } })
const nestedRun = simulate(nestedEditor)
// @ts-expect-error a grandchild edit still requires a string
nestedRun.children.editor?.children.draft?.send({ _tag: "edit", draft: 3 })
// @ts-expect-error the simulator controls task completions
nestedRun.children.editor?.children.draft?.send("save.done")
explore(nestedEditor, {
  events: [],
  tasks: {},
  // @ts-expect-error each level of child samples is required
  children: { editor: { events: [], tasks: {} } },
  invariants: {},
})
explore(composed, {
  events: [],
  tasks: {},
  // @ts-expect-error the save service returns void
  children: { draft: { events: [], tasks: { save: [{ value: "bad" }] } } },
  invariants: {},
})

const channel = actor(socket)
// @ts-expect-error io is a join, not a child
void channel.children.io
channel.attempt({
  // @ts-expect-error join replies stay private
  _tag: "io.done",
  reader: { _tag: "closed", bytes: 1 },
  writer: { _tag: "closed", bytes: 3 },
})
// @ts-expect-error join members keep their own event fields
channel.children.reader?.attempt({ _tag: "finish", bytes: "3" })
// @ts-expect-error a join needs at least one member
join({}, "ready")
// @ts-expect-error each selected state belongs to the corresponding child
join({ lamp: [light, "absent"] }, "ready")
machine("busy", {
  // @ts-expect-error a join must target a parent state
  busy: { wait: join({ lamp: [light, "on"] }, "missing") },
})
machine("busy", {
  // @ts-expect-error the projector needs a number but lamp returns a tagged state
  busy: { wait: join({ lamp: [light, "on"] }, "ready") },
  ready: state(({ lamp }: { lamp: number }) => ({ lamp }))({}),
})

async function restoreSocket(text: string) {
  const result = await store.restore(text)
  if (result._tag !== "ok") return
  actor(socket, { restore: result.value })
  // @ts-expect-error select exactly one starting position
  actor(socket, { restore: result.value, initial: "connected" })
  // @ts-expect-error positions cannot be transferred between different trees
  actor(checkout, { restore: result.value })
}
void restoreSocket
// @ts-expect-error a raw object must be decoded first
actor(socket, { restore: { state: { _tag: "connected" }, children: {} } })
machine("busy", {
  busy: {
    lamp: child(light),
    // @ts-expect-error a join member needs a distinct name
    wait: join({ lamp: [light, "on"] }, "ready"),
  },
  ready: {},
})

const sync = join({ lamp: [light, "on"] }, "idle")
const syncTask = task({ done: "idle", fail: "idle" })
machine("idle", {
  // @ts-expect-error a task already owns sync.done on another row
  idle: { sync },
  active: { sync: syncTask },
})
machine<{ state: Cases<{ idle: void; active: void }>; event: never }>()({
  initial: "idle",
  states: {
    // @ts-expect-error explicit contracts also reserve sync.done
    idle: { sync },
    active: { sync: syncTask },
  },
})
const panelWithComposed = machine("here", { here: { doc: child(composed) } })
const panelActor = actor(panelWithComposed, {
  children: { doc: { children: { draft: { tasks: { save: async () => {} } } } } },
})
const document = panelActor.children.doc
document?.children.draft?.at("idle")?.edit({ draft: "nested" })
// @ts-expect-error a nested draft's task completion stays private
document?.children.draft?.attempt("save.done")

const paris = city.next.search({ city: "Paris" })
paris.state.city.trim()
paris.next["lookup.done"]({ value: { place: "Paris" } }).state.place.trim()
const maps = actor(city, { tasks: { lookup: async (city) => ({ place: city.trim() }) } })
maps.at("idle")?.search({ city: "Lyon" })
// @ts-expect-error search needs a city
maps.at("idle")?.search()
// @ts-expect-error public payloads keep their field type
city.next.search({ city: 42 })
// @ts-expect-error excess literal fields
city.next.search({ city: "Paris", extra: 1 })
// @ts-expect-error reserved tag
city.next.search({ city: "Paris", _tag: "ready" })
// @ts-expect-error a service must return the destination fields
actor(city, { tasks: { lookup: async (city) => ({ place: city.length }) } })
// @ts-expect-error private success stays private
maps.attempt({ _tag: "lookup.done", value: { place: "Paris" } })
// @ts-expect-error the replay value also needs place
paris.next["lookup.done"]({ value: { city: "Paris" } })
machine("idle", {
  // @ts-expect-error an explicit result must agree with the direct destination
  idle: { load: task<number>()({ done: "loaded", fail: "idle" }) },
  loaded: state<{ place: string }>().pick(["place"])({}),
})
machine("idle", {
  // @ts-expect-error timers have no result
  idle: { timer: after(2, "loaded") },
  loaded: state<{ place: string }>().pick(["place"])({}),
})
machine("idle", {
  // @ts-expect-error failures still require an explicit mapping
  idle: { load: task({ done: "idle", fail: "loaded" }) },
  loaded: state<{ place: string }>().pick(["place"])({}),
})
// @ts-expect-error a trusted result cannot supply a state tag
actor(city, { tasks: { lookup: async (place) => ({ place, _tag: "forged" }) } })
// @ts-expect-error a tagged alternative also reserves the discriminant
state<{ city: string } | { _tag: "x" }>()
// @ts-expect-error built-in Date instances lose prototype methods when spread into state
state<Date>()
// @ts-expect-error projector state also rejects built-in Date instances
state((d: Date) => d)
// @ts-expect-error RegExp instances cannot be state records
state<RegExp>()
// @ts-expect-error Map instances cannot be state records
state<Map<string, number>>()
// @ts-expect-error Set instances cannot be state records
state<Set<string>>()
// @ts-expect-error WeakMap instances cannot be state records
state<WeakMap<object, number>>()
// @ts-expect-error WeakSet instances cannot be state records
state<WeakSet<object>>()
// @ts-expect-error Promise instances cannot be state records
state<Promise<number>>()
// @ts-expect-error Error instances lose non-enumerable fields and prototype when spread
state<Error>()
// @ts-expect-error Error subclasses cannot be state records
state<TypeError>()
// @ts-expect-error typed arrays cannot be state records
state<Uint8Array>()
// @ts-expect-error ArrayBuffer instances cannot be state records
state<ArrayBuffer>()
class BoxedCounter {
  count = 0
  inc() {
    return this.count + 1
  }
}
// @ts-expect-error class instances with prototype methods cannot be state records
state<BoxedCounter>()
// @ts-expect-error unions containing non-plain built-ins are rejected
state<{ id: string } | Date>()
// @ts-expect-error schemas targeting Date are rejected
schema(z.date())
// Plain records holding built-in values as fields remain valid.
state<{
  createdAt: Date
  names: Set<string>
  ids: Map<string, number>
  pattern: RegExp
  error?: Error
}>()
state<{ name: string; message: string }>()
state<Record<string, unknown>>()

// @ts-expect-error groups are destinations, never runtime states
player.step("active", "pause")
// @ts-expect-error a local state is not a global alias
player.step("playing", "seek")
// @ts-expect-error the nested initial state must exist
nest("missing", { first: {} })()
// @ts-expect-error a nested target must resolve
machine("active", { active: nest("first", { first: { go: "missing" } })() })
// @ts-expect-error the outer scope cannot see an unqualified leaf
machine("closed", { closed: { go: "first" }, active: nest("first", { first: {} })() })
// @ts-expect-error only groups have history
machine("closed", { closed: { go: history("closed") }, active: nest("first", { first: {} })() })
// @ts-expect-error the initial leaf requires its fields
machine("open", { open: nest("first", { first: state<{ file: string }>()({}) })() })
// @ts-expect-error duplicate task declarations in separate leaves still conflict
machine("open", {
  open: nest("first", {
    first: { load: task({ done: "second", fail: "second" }) },
    second: { load: task({ done: "first", fail: "first" }) },
  })(),
})
export const workspace = machine("closed", {
  closed: { resume: history("open") },
  open: nest("new", { new: { edit: "draft" }, draft: state<{ text: string }>().pick(["text"])({}) })({
    close: "closed",
    deadline: after(1000, "closed"),
    sync: task({ done: "closed", fail: "closed" }),
  }),
})
// @ts-expect-error a nested path has unambiguous segments
machine("active", { active: nest("a.b", { "a.b": {} })() })
const reserved = nest("new", { new: state<{ _history?: number }>()({}) })()
// @ts-expect-error opting into history reserves its storage key
machine("closed", { closed: { go: history("open") }, open: reserved })

// Excess-property enforcement on non-fresh variables, stay(), union decision arms, union state arms, and initial states.
const nonFreshExtra = { id: 1, secret: "leak" }
machine("idle", {
  // @ts-expect-error non-fresh object with extra key is rejected on to()
  idle: { load: to("loaded", () => nonFreshExtra) },
  loaded: state<{ id: number }>()({}),
})
machine(
  { _tag: "loaded", id: 0 },
  {
    // @ts-expect-error non-fresh object with extra key is rejected on stay()
    loaded: state<{ id: number }>()({ bump: stay(() => nonFreshExtra) }),
  },
)
machine(
  { _tag: "loaded", id: 0 },
  {
    // @ts-expect-error union decision arm with extra key is rejected on stay()
    loaded: state<{ id: number }>()({
      maybe: stay(({ id }, { ok }: { ok: boolean }) => (ok ? nonFreshExtra : { id })),
    }),
  },
)
machine(
  { _tag: "loaded", id: 0 },
  {
    // @ts-expect-error emitted payload with extra key is rejected
    loaded: state<{ id: number }>()({ emitExtra: stay(() => emit(nonFreshExtra, { _tag: "done" })) }),
  },
)
const mergedUnion = { a: 1, b: "oops" }
machine("idle", {
  // @ts-expect-error object mixing fields from separate union arms is rejected
  idle: { load: to("loaded", () => mergedUnion) },
  loaded: state<{ a: number } | { b: string }>()({}),
})
const validUnion = machine("idle", {
  idle: { load: to("loaded", (_, { flag }: { flag: boolean }) => (flag ? { a: 1 } : { b: "ok" })) },
  loaded: state<{ a: number } | { b: string }>()({}),
})
void validUnion
const extraInitial = { _tag: "loaded" as const, id: 1, leaked: true }
// @ts-expect-error non-fresh initial state with extra field is rejected
machine(extraInitial, { loaded: state<{ id: number }>()({}) })
// @ts-expect-error key list must cover every field of S
state<{ a: string; b?: number }>().pick(["a"])
// @ts-expect-error key list rejects unknown keys
state<{ a: string }>().pick(["a", "typo"])
// @ts-expect-error bare state<S>() without keys or projector rejects bare event passthrough
machine("idle", { idle: { load: "loaded" }, loaded: state<{ id: number }>()({}) })
