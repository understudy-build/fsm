import { paymentMachine } from "../examples/payment.js"
import { search, searchBox } from "../examples/search.js"
import {
  match,
  group,
  child,
  task,
  after,
  actor,
  emit,
  refuse,
  machine,
  state,
  request,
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
box.send({ _tag: "search", query: "rivers" })
// @ts-expect-error a stale network reply cannot be forged via the public actor
box.send({ _tag: "found", hits: [] })
// @ts-expect-error search carries a payload
box.send("search")
// @ts-expect-error an actor must consume every output
actor(search)
// @ts-expect-error unknown work state
actor(light, { work: { out: () => {} } })
// @ts-expect-error a work reply must be an event
actor(light, { work: { off: () => "bad" } })
// @ts-expect-error override must carry destination fields
actor(search, { initial: { _tag: "loading" }, onOutput: () => {} })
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
// @ts-expect-error a worker cannot return an event unavailable in its own state
actor(light, { work: { off: () => "turnOff" } })
actor(search, {
  onOutput: () => {},
  work: {
    loading: ({ query }, { send }) => {
      query.trim()
      // @ts-expect-error loading has no retry handler
      send("retry")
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
// @ts-expect-error a watcher needs a nonempty lifetime
actor(light, { watch: [{ from: [], run: () => {} }] })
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
load?.found({ hits: [] })
// @ts-expect-error the call requires data even for a live handle
load?.search()
// @ts-expect-error only loading can cancel
box.at("idle")?.cancel()
// @ts-expect-error a stream must stop when the last subscriber leaves
actor(light, { work: { off: { onUnsubscribe: "finish", run: () => () => {} } } })

const identify = machine<{
  state: Cases<{ start: void; done: void }>
  event: { _tag: "choose"; id: number } | { _tag: "choose"; name: string }
}>()({ initial: "start", states: { start: { choose: "done" }, done: {} } })
identify.next.choose({ id: 3 })
identify.next.choose({ name: "three" })
// @ts-expect-error a union of required payloads still requires one payload
identify.next.choose()

// @ts-expect-error an object cannot identify a long-lived resource
actor(light, { each: { keys: () => [{}], run: () => {} } })
actor(light, {
  each: {
    keys: (s) => [s._tag],
    run(id, { send }) {
      const key: "on" | "off" = id
      // @ts-expect-error every worker still needs to send a known event
      send("blink")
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
client.send({ _tag: "receive", n: 1 })
// @ts-expect-error private methods cannot be captured
client.at("active")?.receive({ n: 1 })
// @ts-expect-error observers must send events to edit committed data
client.get().n = 4

const defineRequest = machine<{ state: S; event: E; tasks: { active: number } }>()
const lookup = defineRequest({
  initial: "idle",
  states: {
    idle: { start: to("active", (_, { id }) => ({ id })) },
    active: {
      stop: "idle",
      [task]: { done: to("active", (_, n) => ({ id: n + 1 })), fail: "idle" },
    },
  },
})
const worker = actor(lookup, { work: { active: async ({ id }) => id } })
worker.send("stop")
lookup.step({ _tag: "active", id: 2 }, { _tag: "active.done", value: 5 }).state.id.toFixed()
// @ts-expect-error completion is private to the actor
worker.send({ _tag: "active.done", value: 2 })
// @ts-expect-error failure is private to the actor
worker.at("active")?.["active.fail"]({ error: "offline" })
// @ts-expect-error pure replay needs the task result
lookup.step({ _tag: "active", id: 2 }, "active.done")
// @ts-expect-error the implementation is mandatory
actor(lookup)
// @ts-expect-error the work dictionary must bind every task
actor(lookup, { work: {} })
// @ts-expect-error supplying unrelated options cannot skip task binding
actor(lookup, { onError: () => {} })
// @ts-expect-error the promise must return the declared value
actor(lookup, { work: { active: async () => "wrong" } })
// @ts-expect-error every task defines a failure edge
defineRequest({ initial: "idle", states: { idle: {}, active: { [task]: { done: "idle" } } } })
// @ts-expect-error missing task on declared state
defineRequest({ initial: "idle", states: { idle: {}, active: {} } })
defineRequest({
  initial: "idle",
  // @ts-expect-error task result has an excess field on the destination
  states: { idle: {}, active: { [task]: { done: to("idle", (_, id) => ({ id })), fail: "idle" } } },
})
define({
  initial: "idle",
  // @ts-expect-error timers require all destination fields
  states: { idle: { [after]: [5, "active"] }, active: {} },
})

const response = machine<{ state: S; event: E; tasks: { active: "paid" | "challenged" } }>()
response({
  initial: "idle",
  // @ts-expect-error a new response needs an explicit branch
  states: { idle: {}, active: { [task]: { match: { paid: "idle" }, fail: "idle" } } },
})
response({
  initial: "idle",
  states: {
    idle: {},
    // @ts-expect-error response names must belong to the result type
    active: { [task]: { match: { paid: "idle", challenged: "idle", typo: "idle" }, fail: "idle" } },
  },
})
response({
  initial: "idle",
  states: {
    idle: {},
    // @ts-expect-error unknown exceptions must be narrowed before reading fields
    active: { [task]: { done: "idle", fail: to("active", (_, error) => ({ id: error.id })) } },
  },
})
const toast = machine({
  initial: "hidden",
  states: { hidden: { show: "visible" }, visible: { [after]: [1000, "hidden"] } },
})
toast.next.show().next["visible.after"]()
// @ts-expect-error the timer belongs to the machine
actor(toast).send("visible.after")
// @ts-expect-error a timer cannot reference a missing state
machine({ initial: "hidden", states: { hidden: { [after]: [100, "missing"] } } })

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

const name = state({ name: "string" })
const id = state({ id: "number" })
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
machine("idle", { idle: { [after]: [5, "chosen"] }, chosen: name({}) })
// @ts-expect-error typo on an incoming edge
machine("idle", { idle: { select: "chosn" }, chosen: name({}) })
// @ts-expect-error a mapper must return destination fields
machine("idle", { idle: { select: to("chosen", () => ({})) }, chosen: name({}) })
// @ts-expect-error extra mapper fields cannot be silently retained
machine("idle", { idle: { select: to("chosen", () => ({ name: "a", extra: 2 })) }, chosen: name({}) })
// @ts-expect-error deadlines cannot collide with public events
machine("idle", { idle: { [after]: [5, "idle"], "idle.after": "idle" } })
// @ts-expect-error required and optional forms must have distinct names
state({ id: "number", "id?": "number" })
// @ts-expect-error the discriminant cannot be declared as data
state({ _tag: "string" })
const submit = request<"ok" | "denied">()
const submitter = machine("idle", {
  idle: { submit: "busy" },
  busy: id({ [task]: submit({ input: "id", match: { ok: "idle", denied: "idle" }, fail: "idle" }) }),
})
actor(submitter, { work: { busy: async (n) => (n > 0 ? "ok" : "denied") } })
// @ts-expect-error the input selector takes the id alone
actor(submitter, { work: { busy: async ({ id }) => (id ? "ok" : "denied") } })
// @ts-expect-error a new result must be handled before the service can return it
actor(submitter, { work: { busy: async () => "unknown" } })
// @ts-expect-error the request must have a worker
actor(submitter)
// @ts-expect-error public calls cannot settle a request
actor(submitter, { work: { busy: async () => "ok" } }).send({ _tag: "busy.done", value: "ok" })
// @ts-expect-error the request must cover denied too
id({ [task]: submit({ input: "id", match: { ok: "idle" }, fail: "idle" }) })
// @ts-expect-error only state fields can supply a task input
id({ [task]: submit({ input: "missing", match: { ok: "idle", denied: "idle" }, fail: "idle" }) })
// @ts-expect-error a deadline must be a pair
machine("idle", { idle: { [after]: "idle" } })
// @ts-expect-error task options must be known
machine("idle", { idle: { [task]: { done: "idle", fail: "idle", typo: "idle" } } })

const draft = state({ draft: "string" })
const writing = state({ current: "string", "queued?": "string" })
const save = draft.to("saving", ({ draft }) => ({ current: draft.trim() }))
const editor = machine("idle", {
  idle: { edit: "editing" },
  editing: draft({ [after]: [100, save] }),
  saving: (on) =>
    on(writing, {
      edit: stay(({ current }, { draft }) => ({ current, queued: draft.trim() })),
    }),
  failed: draft({ retry: save }),
})
const pending = editor.next.edit({ draft: "A" }).next["editing.after"]()
pending.next.edit({ draft: "" })
editor.step({ _tag: "failed", draft: "" }, "retry").state.current.toUpperCase()
// @ts-expect-error an input shape on stay still requires an edit payload
pending.next.edit()
// @ts-expect-error the live method requires the same text as pure replay
actor(editor).at("saving")?.edit({ draft: false })
// @ts-expect-error extracted transitions cannot read fields of another shape
draft.to("saving", ({ current }) => ({ current }))
machine("idle", {
  saving: (on) =>
    on(writing, {
      // @ts-expect-error edit is declared later and its draft is a string
      edit: stay(({ current }, { draft }) => ({ current, queued: draft.toFixed() })),
      // @ts-expect-error rename shares the payload of editing, without a current field
      rename: stay(({ current }, edit) => ({ current: edit.current ?? current })),
    }),
  idle: { edit: "editing", rename: "editing" },
  editing: draft({}),
})
// @ts-expect-error a transition bound to the draft cannot run on an unrelated source
machine("idle", { idle: { save }, saving: writing({}) })
const emptySave = draft.to("saving", () => ({}))
// @ts-expect-error the destination still requires current
machine("idle", { idle: {}, editing: draft({ save: emptySave }), saving: writing({}) })
const wrongEdit = draft({ edit: stay(id, ({ draft }) => ({ draft })) })
// @ts-expect-error a queued edit cannot redefine the public edit payload
machine("idle", { idle: { edit: "editing" }, editing: wrongEdit })

const choosing = group({ first: { next: "second" }, second: {} }, { cancel: "closed" })
const wizard = machine("first", { ...choosing.states, closed: {} })
wizard.next.next().next.cancel()
// @ts-expect-error a group's defaults do not leak to unrelated states
wizard.next.cancel().next.cancel()
// @ts-expect-error the machine validates inherited destinations
machine("first", { ...choosing.states })
// @ts-expect-error group work must have a shared lifetime
group({ first: {} }, { [after]: [5, "first"] })
// @ts-expect-error empty groups have no lifetime
group({})

const answer = state({ amount: "number" })
const dialog = machine("asking", {
  asking: { yes: "accepted", no: "declined" },
  accepted: answer({}),
  declined: {},
})
const order = machine("open", {
  open: { accept: "paid", cancel: "closed" },
  paid: answer({}),
  closed: {},
})
const prompt = child(dialog, {
  done: { accepted: ({ amount }) => ({ _tag: "accept", amount }), declined: "cancel" },
})
const owner = actor(order, { work: { open: prompt } })
prompt.get(owner)?.at("asking")?.yes({ amount: 1 })
// @ts-expect-error child action payloads stay typed
prompt.get(owner)?.at("asking")?.yes({ amount: "one" })
// @ts-expect-error a borrowed child cannot outlive or stop its owner
prompt.get(owner)?.stop()
// @ts-expect-error unknown child state
child(dialog, { done: { absent: "cancel" } })
// @ts-expect-error a result only sees the fields on its own state
child(dialog, { done: { declined: ({ amount }) => ({ _tag: "accept", amount }) } })
// @ts-expect-error this row cannot handle the child's results
actor(order, { work: { closed: prompt } })
// @ts-expect-error the parent requires an amount
actor(order, { work: { open: child(dialog, { done: { accepted: "accept" } }) } })
// @ts-expect-error payment still requires its services and output handlers
child(paymentMachine)

const siblings = child(dialog, { initial: (id: number) => ({ _tag: "accepted", amount: id }) })
actor(order, { each: { keys: () => [1, 2], run: siblings } })
siblings.get(owner, 1)?.send("no")
// @ts-expect-error a numeric child needs a numeric key
siblings.get(owner, "1")
// @ts-expect-error keyed children cannot be installed on a single state
actor(order, { work: { open: siblings } })
// @ts-expect-error the selected keys do not match the child's input
actor(order, { each: { keys: () => ["a"], run: siblings } })
// @ts-expect-error the initial state is missing the amount
child(dialog, { initial: () => ({ _tag: "accepted" }) })
// @ts-expect-error a mapper must return a valid event including all fields
actor(order, { work: { open: child(dialog, { done: { accepted: () => ({ _tag: "accept" }) } }) } })
// @ts-expect-error a group also requires a state builder to receive its row
group({ accepted: answer })
// @ts-expect-error an array is not an event table
group({ accepted: [] })

actor(order, { work: { open: child(dialog, { done: { declined: () => "cancel" } }) } })
const invoice = machine("idle", {
  idle: { buy: "review" },
  review: answer({ accept: "paid" }),
  paid: answer({}),
})
actor(invoice, {
  work: {
    review: child(dialog, {
      initial: ({ amount }) => ({ _tag: "accepted", amount }),
      done: { accepted: ({ amount }) => ({ _tag: "accept", amount }) },
    }),
  },
})
