import * as v from "valibot"
import { z } from "zod"

import { account } from "../examples/account.js"
import { checkout } from "../examples/checkout.js"
import { search as city } from "../examples/city.js"
import { editor as composed } from "../examples/editor.js"
import { paymentMachine } from "../examples/payment.js"
import { player } from "../examples/player.js"
import { search, searchBox } from "../examples/search.js"
import { store } from "../examples/socket-store.js"
import { socket } from "../examples/socket.js"
import { watch } from "../src/activities.js"
import { child, group, history, join, nest } from "../src/compose.js"
import {
  task,
  after,
  actor,
  refuse,
  machine,
  on,
  data,
  discard,
  schema,
  to,
  stay,
  skip,
  type DataOf,
  type Input,
  type ViewOf,
} from "../src/index.js"
import { simulate, explore } from "../src/verify.js"
import { emit, match, match as matchOutput, when } from "../src/workflow.js"
const light = machine({ initial: "off", states: { off: { turnOn: "on" }, on: { turnOff: "off" } } })
// @ts-expect-error a known event on the wrong source must not widen the source
light.step(light.initial, "turnOff")
// @ts-expect-error missing initial row
machine({ initial: "unknown", states: { off: {} } })
type S = { idle: void; active: { id: number } }
type E = { start: { id: number }; stop: void }
const define = machine<{ state: S; event: E }>()
// The rejected tables reach every state, so only the expected mistake can fail them.
const enter = to("active", () => ({ id: 1 }))
// @ts-expect-error missing state
define({ initial: "idle", states: { idle: {} } })
// @ts-expect-error extra state
define({ initial: "idle", states: { idle: {}, active: {}, done: {} } })
// @ts-expect-error extra event with another valid key
define({ initial: "idle", states: { idle: { start: enter, typo: "idle" }, active: {} } })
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
box.attempt("search", { query: "rivers" })
// @ts-expect-error machine-wide untyped send is not exposed on Actor
box.send("search", { query: "rivers" })
// @ts-expect-error a stale network reply cannot be forged via the public actor
box.attempt("fetch.done", { value: [] })
// @ts-expect-error search carries a payload
box.attempt("search")
// @ts-expect-error an actor must consume every output and bind tasks
actor(search)
// @ts-expect-error unknown watch binding rejected
actor(light, { watch: { missing: () => {} } })
// @ts-expect-error unknown task binding rejected
actor(light, { tasks: { missing: async () => {} } })
actor(search, {
  // @ts-expect-error override must carry destination fields
  initial: { state: "loading" },
  onOutput: () => {},
  tasks: { fetch: async () => [] },
})
const payment = machine<{ state: S; event: E; output: { type: "notify" }; reason: "blocked" }>()
payment({
  initial: "idle",
  states: {
    idle: {
      // @ts-expect-error wrong output
      start: to("idle", () => emit(undefined, { type: "bad" })),
      stop: enter,
    },
    active: {},
  },
})
payment({
  initial: "idle",
  // @ts-expect-error wrong refusal reason
  states: { idle: { start: to("idle", () => refuse("unknown")), stop: enter }, active: {} },
})
const watchedSearch = machine(
  { state: "loading", data: { query: "" } },
  {
    loading: on(data<{ query: string }>, {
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
match(current, { by: "state", match: { idle: () => "idle" } })
const label = { idle: () => 0, loading: () => 0, ready: () => 0, failed: () => 0 }
match(current, { by: "state", match: label })
// @ts-expect-error no state is named unknown
match(current, { by: "state", match: { ...label, unknown: () => 0 } })
// @ts-expect-error data does not tell the states apart
match(current, { by: "data", match: label })

define({
  initial: "idle",
  // @ts-expect-error a mapper must return fields synchronously, including for empty states
  states: { idle: { start: to("idle", async () => {}), stop: enter }, active: {} },
})
define({
  initial: "idle",
  // @ts-expect-error the destination owns id only
  states: { idle: { start: to("active", () => ({ id: 42, typo: "!" })) }, active: {} },
})
define({
  initial: "idle",
  // @ts-expect-error an unconditional target cannot precede a fallback
  states: { idle: { start: ["idle", "idle"], stop: enter }, active: {} },
})
// @ts-expect-error an internal event must be handled somewhere in the table
define({ initial: "idle", internal: ["stop"], states: { idle: { start: enter }, active: {} } })

const optionalRow: { stop?: "idle" } = {}
const optional = define({
  initial: "idle",
  states: { idle: { ...optionalRow, start: enter }, active: {} },
})
// @ts-expect-error an optional row entry cannot guarantee a strict result
optional.step("idle", "stop")

// @ts-expect-error a pure method is available only in the current row
light.next.turnOff()
// @ts-expect-error a no-payload method takes no arguments
light.next.turnOn({})
declare const results: DataOf<typeof search, "ready">
results.hits satisfies readonly string[]
results.query satisfies string
declare const failure: DataOf<typeof search, "failed">
failure.error satisfies "offline" | "timeout"
failure.query satisfies string
// @ts-expect-error search carries a query
search.next.search()
// @ts-expect-error a payload carries only its own fields
search.next.search({ query: "river", type: "cancel" })
define({
  initial: "idle",
  // @ts-expect-error staying in active requires its complete fields
  states: { idle: { start: enter }, active: { stop: stay(() => {}) } },
})
define({
  initial: "idle",
  // @ts-expect-error an update cannot add fields to idle
  states: { idle: { start: stay(() => ({ id: 42 })), stop: enter }, active: {} },
})

const load = box.view.send
// @ts-expect-error a visit exposes no private replies
load["fetch.done"]({ value: [] })
// @ts-expect-error the call requires data even for a live handle
load.search?.()
// @ts-expect-error only loading can cancel
box.view.send.cancel()
// @ts-expect-error watch does not accept onUnsubscribe
machine("off", { off: { feed: watch({ onUnsubscribe: "finish" }) } })

const identify = machine<{
  state: { start: void; done: void }
  event: { choose: { id: number } | { name: string } }
}>()({ initial: "start", states: { start: { choose: "done" }, done: {} } })
identify.next.choose({ id: 3 })
identify.next.choose({ name: "three" })
// @ts-expect-error a union of required payloads still requires one payload
identify.next.choose()

// @ts-expect-error an object cannot identify a long-lived keyed watch
machine("off", { off: { feed: watch()(() => [{}], {}) } })
const keyedLight = machine("off", {
  off: { feed: watch<"tick">()(() => ["off"] as const, { each: "on" }) },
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
  state: { active: { n: number } }
  event: { read: void; clear: void; receive: { n: number } }
}>()({
  initial: { state: "active", data: { n: 1 } },
  internal: ["receive"],
  states: {
    active: {
      read: stay(({ n }) => emit({ n }, { type: "request", n })),
      clear: stay(() => emit({ n: 0 }, { type: "clear" }, { type: "done" })),
      receive: stay((_, { n }) => emit({ n }, { type: "update", count: n })),
    },
  },
})
// @ts-expect-error output handling is mandatory
actor(service)
// @ts-expect-error each emitted output needs a handler
actor(service, { onOutput: {} })
const client = actor(service, {
  onOutput: (item) =>
    matchOutput(item, {
      by: "type",
      match: {
        request: ({ n }) => n.toFixed(),
        clear: () => {},
        done: () => {},
        update: ({ count }) => count.toFixed(),
      },
    }),
})
// @ts-expect-error a tag inferred directly from an inline return remains a literal
const badOutput: import("../src/workflow.js").OutputOf<typeof service> = { type: "bad" }
void badOutput

// @ts-expect-error the worker owns the response
client.attempt("receive", { n: 1 })
// @ts-expect-error private methods cannot be captured
client.view.send.receive?.({ n: 1 })
// @ts-expect-error observers must send events to edit committed data
client.get().data = { n: 4 }

const lookup = define({
  initial: "idle",
  states: {
    idle: { start: to("active", (_, { id }) => ({ id })) },
    active: {
      stop: "idle",
      refresh: task(data<number>, { done: to("active", (_, n) => ({ id: n + 1 })), fail: "idle" }),
    },
  },
})
const worker = actor(lookup, { tasks: { refresh: async ({ id }) => id } })
worker.attempt("stop")
lookup
  .step({ state: "active", data: { id: 2 } }, { type: "refresh.done", data: 5 })
  .data.id.toFixed()
// @ts-expect-error completion is private to the actor
worker.attempt("refresh.done", 2)
// @ts-expect-error failure is private to the actor
worker.view.send?.["refresh.fail"]({ error: "offline" })
// @ts-expect-error pure replay needs the task result
lookup.step({ state: "active", data: { id: 2 } }, "refresh.done")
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
    idle: { start: enter },
    // @ts-expect-error task result has an excess field on the destination
    active: { load: task(data<number>, { done: to("idle", (_, id) => ({ id })), fail: "idle" }) },
  },
})
define({
  initial: "idle",
  // @ts-expect-error timers require all destination fields
  states: { idle: { deadline: after(5, "active") }, active: {} },
})
const charge = data<"paid" | "challenged">
// @ts-expect-error a new response needs an explicit branch
task(charge, { match: { paid: "idle" }, fail: "idle" })
define({
  initial: "idle",
  states: {
    idle: { start: enter },
    active: {
      // @ts-expect-error response names must belong to the result type
      charge: task(charge, {
        match: { paid: "idle", challenged: "idle", typo: "idle" },
        fail: "idle",
      }),
    },
  },
})
define({
  initial: "idle",
  states: {
    idle: { start: enter },
    active: {
      // @ts-expect-error unknown exceptions must be narrowed before reading fields
      charge: task(charge, { done: "idle", fail: to("active", (_, error) => ({ id: error.id })) }),
    },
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
// @ts-expect-error any string is not the name of a state
machine("hidden", { hidden: { show: to(String("visible")) }, visible: { hide: "hidden" } })
const expiry = after(10, { key: (s: { id: string }) => s.id.toLowerCase(), next: "done" })
// @ts-expect-error a fieldless state cannot host a timer keyed by id
machine("idle", { idle: { timeout: expiry }, done: {} })
machine("idle", {
  // @ts-expect-error inline selectors also require a compatible source
  idle: { timeout: after(10, { key: (s: { id: string }) => s.id, next: "done" }) },
  done: {},
})
const timed = machine(
  { state: "busy", data: { id: "A", count: 0 } },
  {
    busy: on(data<{ id: string; count: number }>, {
      timeout: expiry,
      refresh: after(2, { key: ({ count }) => count.toFixed(), next: "done" }),
    }),
    done: {},
  },
)
const expired: "done" = timed.next["timeout.after"]().state
void expired
const { refresh } = on(data<{ id: string }>, {
  refresh: task({ key: ({ id }) => id.toLowerCase(), done: "idle", fail: "idle" }),
})
// @ts-expect-error the state also owns the task selector
machine("idle", { idle: { refresh } })
declare const loaded: DataOf<typeof account, "ready">
loaded.profile.name satisfies string
loaded.permissions satisfies readonly ("read" | "write")[]
declare const rejected: DataOf<typeof account, "failed">
rejected.reason satisfies "profile" | "permissions" | "timeout"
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
rehearsal.job("confirm").resolve({ type: "redirect" })
// @ts-expect-error private replies cannot be forged through simulation
rehearsal.send("pay.done", "paid")
// @ts-expect-error a public payment on idle does not expose a pay action on paying
rehearsal.get().data.pay()
const live = actor(paymentMachine, {
  tasks: { pay: async () => "paid", confirm: async () => ({ type: "paid" }) },
  onOutput: () => {},
})
// @ts-expect-error service and public event sharing a name cannot leak into each other's rows
live.view.send.pay({ invoice: "I" })
// @ts-expect-error exploration must sample the service's result type
explore(lookup, { events: [], tasks: { refresh: [{ value: "no" }] }, invariants: {} })
const ordinary = machine<{
  state: { idle: void }
  event: { "idle.done": { value: number; source: string }; task: void; after: void }
}>()({
  initial: "idle",
  states: { idle: { "idle.done": to("idle"), task: to("idle"), after: to("idle") } },
})
ordinary.next.task().next.after().next["idle.done"]({ value: 3, source: "user" })
// @ts-expect-error a domain event with a .done suffix still requires all of its own fields
ordinary.next["idle.done"]({ value: 3 })

const name = data<{ name: string }>
const id = data<{ id: number }>
const names = machine("idle", { idle: { select: "chosen" }, chosen: on(name, { reset: "idle" }) })
names.next.select({ name: "A" }).next.reset()
// @ts-expect-error input follows its destination
names.next.select()
// @ts-expect-error wrong input
actor(names).view.send.select?.({ name: false })
// @ts-expect-error a state carrying data cannot be the initial bare name
machine("chosen", { idle: { select: "chosen" }, chosen: name })
// @ts-expect-error a public event has a single contract across the graph
machine("idle", { idle: { select: "chosen" }, chosen: on(name, { select: "other" }), other: id })
// @ts-expect-error a deadline cannot carry a field the source lacks
machine("idle", { idle: { deadline: after(5, "chosen") }, chosen: name })
// @ts-expect-error typo on an incoming edge
machine("idle", { idle: { select: "chosn", pick: "chosen" }, chosen: name })
// @ts-expect-error a mapper must return destination fields
machine("idle", { idle: { select: to("chosen", () => {}) }, chosen: name })
// @ts-expect-error extra mapper fields cannot be silently retained
machine("idle", { idle: { select: to("chosen", () => ({ name: "a", extra: 2 })) }, chosen: name })
// @ts-expect-error deadlines cannot collide with public events
machine("idle", { idle: { expire: after(5, "idle"), "expire.after": "idle" } })
// The state name is stored beside the data, so no field name is reserved.
machine("idle", {
  idle: { enter: "page" },
  page: data<{ state: string; data: number; _tag: "x" }>,
}).next.enter({ state: "open", data: 1, _tag: "x" })
machine("idle", {
  idle: { select: "chosen" },
  chosen: data<{ id: number }>,
}).next.select({
  id: 1,
})
const submit = data<"ok" | "denied">
const submitter = machine("idle", {
  idle: { submit: "busy" },
  busy: on(id, {
    send: task(submit, { input: "id", match: { ok: "idle", denied: "idle" }, fail: "idle" }),
  }),
})
actor(submitter, { tasks: { send: async (n) => (n > 0 ? "ok" : "denied") } })
// @ts-expect-error the input selector takes the id alone
actor(submitter, { tasks: { send: async ({ id }) => (id ? "ok" : "denied") } })
// @ts-expect-error a new result must be handled before the service can return it
actor(submitter, { tasks: { send: async () => "unknown" } })
// @ts-expect-error the request must have a worker
actor(submitter)
// @ts-expect-error public calls cannot settle a request
actor(submitter, { tasks: { send: async () => "ok" } }).attempt("send.done", "ok")
// @ts-expect-error the request must cover denied too
on(id, { send: task(submit, { input: "id", match: { ok: "idle" }, fail: "idle" }) })
on(id, {
  // @ts-expect-error only state fields can supply a task input
  send: task(submit, { input: "missing", match: { ok: "idle", denied: "idle" }, fail: "idle" }),
})
// @ts-expect-error a deadline needs a destination
after(10)
// @ts-expect-error task options must be known
machine("idle", { idle: { run: task({ done: "idle", fail: "idle", typo: "idle" }) } })
machine("a", {
  // @ts-expect-error duplicate service names would make ownership ambiguous
  a: { run: task({ done: "b", fail: "a" }) },
  // @ts-expect-error duplicate service names would make ownership ambiguous
  b: { run: task({ done: "b", fail: "a" }) },
})
type Draft = { draft: string }
const draft = data<Draft>
const writing = data<{ current: string; queued?: string }>
const save = to("saving", ({ draft }: Draft) => ({ current: draft.trim() }))
const editor = machine("idle", {
  idle: { edit: "editing" },
  editing: on(draft, { debounce: after(100, save) }),
  saving: on(writing, {
    edit: stay(({ current }, { draft }: Draft) => ({ current, queued: draft.trim() })),
    reject: to("failed", ({ current }) => ({ draft: current })),
  }),
  failed: on(draft, { retry: save }),
})
const pending = editor.next.edit({ draft: "A" }).next["debounce.after"]()
pending.next.edit({ draft: "" })
editor.step({ state: "failed", data: { draft: "" } }, "retry").data.current.toUpperCase()
// @ts-expect-error stay still requires an edit payload
pending.next.edit()
// @ts-expect-error the live method requires the same text as pure replay
actor(editor).view.send.edit?.({ draft: false })
// @ts-expect-error a transition that reads the draft cannot run on an unrelated source
machine("idle", { idle: { save }, saving: writing })
const emptySave = to("saving", ({ draft }: Draft) => void draft)
machine("idle", {
  idle: { edit: "editing" },
  // @ts-expect-error the destination still requires current
  editing: on(draft, { save: emptySave }),
  saving: writing,
})
const wrongEdit = on(draft, {
  edit: stay(({ draft }, { id }: { id: number }) => ({ draft: draft + id })),
})
// @ts-expect-error a queued edit cannot redefine the public edit payload
machine("idle", { idle: { edit: "editing" }, editing: wrongEdit })

const choosing = group({ first: { next: "second" }, second: {} }, { cancel: "closed" })
const wizard = machine("first", { choosing, closed: {} })
wizard.next.next().next.cancel()
// @ts-expect-error a group's defaults do not leak to unrelated states
wizard.next.cancel().next.cancel()
// @ts-expect-error the machine validates inherited destinations
machine("first", { choosing })
// @ts-expect-error a flat group is not a destination: name one of its states
machine("first", { choosing, closed: { reopen: "choosing" } })
machine("first", {
  // @ts-expect-error a misspelled target is reported at its group
  choosing: group({ first: { next: "secnd", skip: "second" }, second: {} }),
})
const steps = group({ first: { next: "second" }, second: {} })
// @ts-expect-error two groups cannot both declare a state
machine("first", { steps, other: group({ second: {} }) })
// @ts-expect-error a row cannot replace a grouped state
machine("first", { steps, second: {} })
// @ts-expect-error a group and a state cannot share a name
machine("first", { first: steps })
machine("first", {
  // @ts-expect-error an event cannot silently stop shared work
  page: group(
    { first: { next: "second" }, second: { late: "first" } },
    { late: after(5, "first") },
  ),
})
machine("idle", {
  // @ts-expect-error only a nested group remembers its last state
  idle: { back: history("page"), read: "first", choose: "menu" },
  page: group({ first: { stop: "idle" } }),
  menu: nest("open", { open: {} })(),
})
const menuPages = machine("list", {
  pages: group(
    { list: { open: "menu" }, menu: nest("empty", { empty: {} })() },
    { close: "closed" },
  ),
  closed: {},
})
const outside: "closed" = menuPages.next.open().next.close().state
void outside

const signUp = machine<{
  state: { name: void; email: void; done: { id: number } }
  event: { next: void; cancel: void; send: { id: number } }
}>()
const send = to("done", (_, { id }: { id: number }) => ({ id }))
const form = signUp({
  initial: "name",
  states: {
    form: group({ name: { next: "email" }, email: { send } }, { cancel: "name" }),
    done: {},
  },
})
const field: "name" | "email" = form.groups.form.names[0]
void field
signUp({
  initial: "name",
  states: {
    // @ts-expect-error a contract checks targets inside a group
    form: group({ name: { next: "emial", cancel: "email" }, email: { send } }),
    done: {},
  },
})
signUp({
  initial: "name",
  states: {
    // @ts-expect-error the contract does not declare this state
    form: group({ name: { next: "email" }, email: { send }, phone: {} }),
    done: {},
  },
})
// @ts-expect-error a contract still needs every state, grouped or not
signUp({ initial: "name", states: { form: group({ name: { next: "email" }, email: {} }) } })
// shared work in a group is allowed when all members share the same declaration
group({ first: {}, second: {} }, { deadline: after(5, "first") })
// @ts-expect-error empty groups have no lifetime
group({})

const answer = data<{ amount: number }>
const dialog = machine("asking", {
  asking: { yes: "accepted", no: "declined" },
  accepted: answer,
  declined: {},
})
const order = machine("open", {
  open: {
    prompt: child(dialog, { done: { accepted: "paid", declined: "closed" } }),
    cancel: "closed",
  },
  paid: answer,
  closed: {},
})
const owner = actor(order)
owner.children.prompt?.view.send.yes?.({ amount: 1 })
// @ts-expect-error child action payloads stay typed
owner.children.prompt?.view.send.yes?.({ amount: "one" })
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
  children: { siblings: { initial: (id) => ({ state: "accepted", data: { amount: id } }) } },
})
keyedOwner.children.siblings?.get(1)?.attempt("no")
// @ts-expect-error ChildRef does not expose untyped machine-wide send
keyedOwner.children.siblings?.get(1)?.send("no")
// @ts-expect-error a numeric child needs a numeric key
keyedOwner.children.siblings?.get("1")
// @ts-expect-error the initial state is missing the amount
actor(keyedOrder, { children: { siblings: { initial: () => ({ state: "accepted" }) } } })
// @ts-expect-error an array is not an event table
group({ accepted: [] })

const invoice = machine("idle", {
  idle: { buy: "review" },
  review: on(answer, {
    dialog: child(dialog, { done: { accepted: "paid" } }),
  }),
  paid: answer,
})
actor(invoice, {
  children: {
    dialog: {
      initial: ({ amount }) => ({ state: "accepted", data: { amount } }),
    },
  },
})

// @ts-expect-error an actor must reject a misspelled watch alongside a valid watch
actor(watchedSearch, { watch: { feed() {}, missing() {} } })

type Caption = { caption?: string }
const blank = machine("idle", {
  idle: { edit: "draft" },
  draft: data<Caption>,
})
// @ts-expect-error a record with only optional fields is still a record
blank.next.edit()
blank.next.edit({})
blank.next.edit({ caption: "draft" })
actor(blank).view.send.edit?.({ caption: "draft" })
actor(blank).attempt("edit", { caption: "draft" })
// @ts-expect-error an optional caption still has to be text
blank.next.edit({ caption: 42 })
const annotated = machine<{ state: { idle: void; draft: Caption }; event: { edit: Caption } }>()({
  initial: "idle",
  states: { idle: { edit: to("draft", (_, caption) => caption) }, draft: {} },
})
annotated.next.edit({ caption: "explicit contract" })

const price = schema(
  z.strictObject({ raw: z.string() }).transform(({ raw }) => ({ cents: Number(raw) })),
)
export const billing = machine("idle", {
  idle: { open: "ready" },
  ready: on(price, {
    repeat: stay(({ cents }) => ({ raw: String(cents) })),
    pay: task({ input: "cents", done: to("paid", (data) => data), fail: "idle" }),
  }),
  paid: schema(v.object({ cents: v.number() })),
})
const bill = billing.next.open({ raw: "25" })
if (bill.status === "accepted") {
  const repeated = bill.next.repeat()
  if (repeated.status === "accepted") repeated.data.cents.toFixed()
}
actor(billing, {
  tasks: {
    pay: async (cents) => {
      cents.toFixed()
    },
  },
}).view.send.open?.({ raw: "4" })
// @ts-expect-error actions consume schema inputs, not stored values
billing.next.open({ cents: 25 })
// @ts-expect-error required schema inputs cannot be omitted
billing.next.open()
// @ts-expect-error the simulator checks the same payload
simulate(billing).send("open", { raw: 3 })
// @ts-expect-error a mapper supplies the input to the transform
machine("idle", { idle: { open: to("ready", () => ({ cents: 25 })) }, ready: price })
// @ts-expect-error a timer carries no data, so it needs a mapper to enter ready
machine("idle", { idle: { timeout: after(2, "ready") }, ready: price })
const parsed = machine("idle", {
  idle: { open: "at", list: "names" },
  at: schema(z.string().transform((text) => new Date(text))),
  names: schema(v.array(v.string())),
})
const date = parsed.next.open("2026-01-01")
if (date.status === "accepted") date.data.getTime().toFixed()
const listed = parsed.next.list(["Ada"])
if (listed.status === "accepted") listed.data[0]?.trim()
// @ts-expect-error the schema reads text, not the stored date
parsed.next.open(new Date())

const passthrough = schema(z.looseObject({ id: z.string() }))
const imports = machine("idle", {
  idle: { load: "loaded" },
  loaded: on(passthrough, { clear: "cleared" }),
  cleared: schema(z.object({})),
})
const importedPage = imports.next.load({ id: "abc", extra: true })
if (importedPage.status === "accepted") importedPage.next.clear({})
// @ts-expect-error an index signature cannot erase required inputs
imports.next.load({ extra: true })
// @ts-expect-error a mapper also needs to supply every named field
machine("idle", { idle: { load: to("loaded", () => ({ extra: true })) }, loaded: passthrough })

const explicit = machine<{
  state: { idle: void; ready: { cents: number } }
  event: { open: { raw: string }; cancel: void }
}>()
explicit({
  initial: "idle",
  states: { idle: { open: "ready" }, ready: on(price, { cancel: "idle" }) },
})
explicit({
  initial: "idle",
  states: {
    idle: { open: to("ready", (_, { raw }) => ({ raw })) },
    ready: on(price, { cancel: "idle" }),
  },
})
explicit({
  initial: "idle",
  // @ts-expect-error the schema input must be available on the declared event
  states: { idle: { open: "ready" }, ready: schema(z.object({ cents: z.number() })) },
})
explicit({
  initial: "idle",
  // @ts-expect-error the schema output must match the declared state
  states: { idle: { open: "ready" }, ready: schema(z.object({ raw: z.string() })) },
})

// @ts-expect-error the draft needs a save service
actor(composed)
// @ts-expect-error the children option is required even with other options
actor(composed, { maxSteps: 10 })
// @ts-expect-error the draft has no other service
actor(composed, { children: { draft: { tasks: { other: async () => {} } } } })
const screen = actor(composed, { children: { draft: { tasks: { save: async () => {} } } } })
// @ts-expect-error the child is absent outside its group
screen.children.draft.get()
// @ts-expect-error child names are not parent events
screen.view.send.draft?.()
// @ts-expect-error child activities stay private
screen.children.draft?.attempt("save.done")
const app = actor(checkout)
// @ts-expect-error child completions are private
app.attempt("approval.done.approved")
// @ts-expect-error even the full payload cannot forge a completion
app.attempt("approval.done.approved", { amount: 5 })
// @ts-expect-error the approval payload requires a number
app.children.approval?.view.send.approve?.({ amount: "5" })
// @ts-expect-error the parent has no approve action
app.view.send.approve?.({ amount: 42 })
// @ts-expect-error the parent cannot dispatch a child name
app.attempt("approval")
// @ts-expect-error private completions are absent from visit actions
app.view.send?.["approval.done.approved"]({ amount: 1 })
machine("review", {
  // @ts-expect-error closed has no amount to supply to the parent
  review: { check: child(checkout, { done: { closed: "paid" } }) },
  paid: answer,
})
machine("review", {
  review: { check: child(checkout, { done: { paid: "paid" } }) },
  paid: data<{ amount: number }>,
})
machine("review", {
  // @ts-expect-error the child supplies a number, not a string
  review: { check: child(checkout, { done: { paid: "paid" } }) },
  paid: data<{ amount: string }>,
})
const paymentParent = machine("open", { open: { payment: child(paymentMachine) } })
actor(paymentParent, {
  children: {
    // @ts-expect-error a child that emits still requires output handlers
    payment: { tasks: { pay: async () => "paid", confirm: async () => ({ type: "paid" }) } },
  },
})
// @ts-expect-error a private completion target must be a parent row
machine("review", { review: { check: child(checkout, { done: { paid: "typo" } }) } })
const route = checkout.next["approval.done.approved"]({ amount: 10 })
route.data.amount.toFixed()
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
        save: async (current, { signal }) => {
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
  paid: answer,
  receipt: data<{ id: string }>,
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
            save: async (current) => {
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
child(light, { initial: "on" })
machine("one", {
  // @ts-expect-error one name cannot describe different child machines
  one: { worker: child(light), go: "two" },
  // @ts-expect-error a different machine could hide a required service
  two: { worker: child(paymentMachine) },
})
machine("one", {
  // @ts-expect-error one name cannot have different completion targets
  one: { worker: child(light, { done: { on: "one" } }), go: "two" },
  // @ts-expect-error the second row must share the same declaration
  two: { worker: child(light, { done: { on: "two" } }) },
})
const reviewOrder = machine<{
  state: { review: void; paid: { amount: number } }
  event: { reset: void }
}>()
reviewOrder({
  initial: "review",
  states: {
    review: { order: child(checkout, { done: { paid: "paid" } }) },
    paid: on(answer, { reset: "review" }),
  },
})
reviewOrder({
  initial: "review",
  states: {
    // @ts-expect-error closed cannot supply amount
    review: { order: child(checkout, { done: { closed: "paid" } }) },
    paid: on(answer, { reset: "review" }),
  },
})
reviewOrder({
  initial: "review",
  states: {
    review: {
      // @ts-expect-error the target must belong to the contract
      order: child(checkout, { done: { paid: "missing" } }),
      reset: to("paid", () => ({ amount: 1 })),
    },
    paid: on(answer, { reset: "review" }),
  },
})
reviewOrder({
  initial: "review",
  states: {
    // @ts-expect-error the explicit contract also rejects conflicting child models
    review: { order: child(light), reset: to("paid", () => ({ amount: 1 })) },
    // @ts-expect-error the child conflicts with the review row
    paid: on(answer, { reset: "review", order: child(paymentMachine) }),
  },
})
const printer = machine("ready", {
  ready: { print: stay(() => emit(undefined, { type: "print" })) },
})
const desk = machine("open", { open: { printer: child(printer) } })
const handlers = { print: () => {}, typo: () => {} }
// @ts-expect-error an output handler must name an output
actor(printer, { onOutput: handlers })
// @ts-expect-error child output handlers are checked too
actor(desk, { children: { printer: { onOutput: handlers } } })
const nestedRun = simulate(nestedEditor)
// @ts-expect-error a grandchild edit still requires a string
nestedRun.children.editor?.children.draft?.send("edit", { draft: 3 })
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
// @ts-expect-error join replies stay private
channel.attempt("io.done", { reader: { bytes: 1 }, writer: { bytes: 3 } })
// @ts-expect-error join members keep their own event fields
channel.children.reader?.attempt("finish", { bytes: "3" })
// @ts-expect-error a join needs at least one member
join({}, "ready")
// @ts-expect-error each selected state belongs to the corresponding child
join({ lamp: [light, "absent"] }, "ready")
machine("busy", {
  // @ts-expect-error a join must target a parent state
  busy: { wait: join({ lamp: [light, "on"] }, "missing") },
})
machine("busy", {
  // @ts-expect-error the destination needs a number but lamp ends without data
  busy: { wait: join({ lamp: [light, "on"] }, "ready") },
  ready: data<{ lamp: number }>,
})

function restoreSocket(text: string) {
  const result = store.restore(text)
  if (result.status !== "ok") return
  actor(socket, { restore: result.value })
  actor(socket, { restore: result.value, initial: undefined })
  actor(socket, { initial: "connected", restore: undefined })
  // @ts-expect-error select exactly one starting position
  actor(socket, { restore: result.value, initial: "connected" })
  // @ts-expect-error even an untyped initial value conflicts with a restored position
  actor(socket, { restore: result.value, initial: JSON.parse(text) })
  // @ts-expect-error positions cannot be transferred between different trees
  actor(checkout, { restore: result.value })
}
void restoreSocket
// @ts-expect-error a raw object must be decoded first
actor(socket, { restore: { state: { state: "connected" }, children: {} } })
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
  idle: on(discard, { sync, go: "active" }),
  active: { sync: syncTask },
})
machine<{ state: { idle: void; active: void }; event: {} }>()({
  initial: "idle",
  starts: ["active"],
  states: {
    // @ts-expect-error explicit contracts also reserve sync.done
    idle: on(discard, { sync }),
    active: { sync: syncTask },
  },
})
const panelWithComposed = machine("here", { here: { doc: child(composed) } })
const panelActor = actor(panelWithComposed, {
  children: { doc: { children: { draft: { tasks: { save: async () => {} } } } } },
})
const document = panelActor.children.doc
document?.children.draft?.view.send.edit?.({ draft: "nested" })
// @ts-expect-error a nested draft's task completion stays private
document?.children.draft?.attempt("save.done")

const paris = city.next.search({ city: "Paris" })
paris.data.city.trim()
paris.next["lookup.done"]({ place: "Paris" }).data.place.trim()
const maps = actor(city, { tasks: { lookup: async (city) => ({ place: city.trim() }) } })
maps.view.send.search?.({ city: "Lyon" })
// @ts-expect-error search needs a city
maps.view.send.search?.()
// @ts-expect-error public payloads keep their field type
city.next.search({ city: 42 })
// @ts-expect-error excess literal fields
city.next.search({ city: "Paris", extra: 1 })
// @ts-expect-error excess literal fields, whatever their name
city.next.search({ city: "Paris", type: "ready" })
// @ts-expect-error a service must return the destination fields
actor(city, { tasks: { lookup: async (city) => ({ place: city.length }) } })
// @ts-expect-error private success stays private
maps.attempt("lookup.done", { place: "Paris" })
// @ts-expect-error the replay value also needs place
paris.next["lookup.done"]({ city: "Paris" })
machine("idle", {
  // @ts-expect-error an explicit result must agree with the direct destination
  idle: { load: task(data<number>, { done: "loaded", fail: "idle" }) },
  loaded: data<{ place: string }>,
})
machine("idle", {
  // @ts-expect-error timers have no result
  idle: { timer: after(2, "loaded") },
  loaded: data<{ place: string }>,
})
machine("idle", {
  // @ts-expect-error failures still require an explicit mapping
  idle: { load: task({ done: "idle", fail: "loaded" }) },
  loaded: data<{ place: string }>,
})
class Counter {
  #count = 0
  next() {
    return ++this.#count
  }
}
const anything = machine(
  { state: "list", data: ["a"] },
  {
    list: on(data<readonly string[]>, {
      add: stay((names, name: string) => [...names, name]),
      date: "at",
      count: "counter",
      either: "either",
    }),
    at: data<Date>,
    counter: on(data<Counter>, { tick: stay((counter) => (counter.next(), counter)) }),
    either: data<{ id: string } | Date | string | Map<string, number>>,
  },
)
anything.next.add("b").data[0]?.trim()
anything.next.date(new Date()).data.getTime().toFixed()
anything.next.count(new Counter()).next.tick().data.next().toFixed()
anything.next.either("text")
anything.next.either(new Map([["a", 1]]))
// @ts-expect-error a list of numbers is not a list of names
machine({ state: "list", data: [1] }, { list: data<string[]> })
// @ts-expect-error a plain record is not a class instance
anything.next.count({ next: () => 1 })
// @ts-expect-error a state that stores data needs it from the start
machine("list", { list: data<string[]> })
// @ts-expect-error a state that discards its data takes none
machine({ state: "idle", data: { extra: 1 } }, { idle: discard })
// Plain records holding built-in values remain valid, as do open dictionaries.
const records = machine("empty", {
  empty: { read: "record", reject: "failure", decode: "fields" },
  record: data<{
    createdAt: Date
    names: Set<string>
    ids: Map<string, number>
    pattern: RegExp
    error?: Error
  }>,
  failure: data<{ name: string; message: string }>,
  fields: data<Record<string, unknown>>,
})
records.next
  .read({ createdAt: new Date(), names: new Set(), ids: new Map(), pattern: /test/ })
  .data.createdAt.getTime()
records.next.reject({ name: "Network", message: "offline" }).data.message.trim()
records.next.decode({ arbitrary: 42 })

// @ts-expect-error groups are destinations, never runtime states
player.step("active", "pause")
// @ts-expect-error a local state is not a global alias
player.step("playing", "seek")
// @ts-expect-error the nested initial state must exist
nest("missing", { first: {} })()
// @ts-expect-error a nested target must resolve
machine("active", { active: nest("first", { first: { go: "missing" } })() })
machine("closed", {
  // @ts-expect-error the outer scope cannot see an unqualified leaf
  closed: { go: "first", open: "active" },
  active: nest("first", { first: {} })(),
})
machine("closed", {
  // @ts-expect-error only groups have history
  closed: { go: history("closed"), open: "active" },
  active: nest("first", { first: {} })(),
})
// @ts-expect-error the initial leaf requires its fields
machine("open", { open: nest("first", { first: data<{ file: string }> })() })
machine("open", {
  // @ts-expect-error duplicate task declarations in separate leaves still conflict
  open: nest("first", {
    first: { load: task({ done: "second", fail: "second" }) },
    second: { load: task({ done: "first", fail: "first" }) },
  })(),
})
export const workspace = machine("closed", {
  closed: { resume: history("open") },
  open: nest("new", { new: { edit: "draft" }, draft: data<{ text: string }> })({
    close: "closed",
    deadline: after(1000, "closed"),
    sync: task({ key: () => 0, done: "closed", fail: "closed" }),
  }),
})
// @ts-expect-error a nested path has unambiguous segments
machine("active", { active: nest("a.b", { "a.b": {} })() })

// Excess-property enforcement on non-fresh variables, stay(), union decision arms, union state arms, and initial states.
const nonFreshExtra = { id: 1, secret: "leak" }
machine("idle", {
  // @ts-expect-error non-fresh object with extra key is rejected on to()
  idle: { load: to("loaded", () => nonFreshExtra) },
  loaded: data<{ id: number }>,
})
machine(
  { state: "loaded", data: { id: 0 } },
  {
    // @ts-expect-error non-fresh object with extra key is rejected on stay()
    loaded: on(data<{ id: number }>, { bump: stay(() => nonFreshExtra) }),
  },
)
machine(
  { state: "loaded", data: { id: 0 } },
  {
    // @ts-expect-error union decision arm with extra key is rejected on stay()
    loaded: on(data<{ id: number }>, {
      maybe: stay(({ id }, { ok }: { ok: boolean }) => (ok ? nonFreshExtra : { id })),
    }),
  },
)
machine(
  { state: "loaded", data: { id: 0 } },
  {
    // @ts-expect-error emitted payload with extra key is rejected
    loaded: on(data<{ id: number }>, {
      emitExtra: stay(() => emit(nonFreshExtra, { type: "done" })),
    }),
  },
)
const mergedUnion = { a: 1, b: "oops" }
machine("idle", {
  // @ts-expect-error object mixing fields from separate union arms is rejected
  idle: { load: to("loaded", () => mergedUnion) },
  loaded: data<{ a: number } | { b: string }>,
})
const validUnion = machine("idle", {
  idle: { load: to("loaded", (_, { flag }: { flag: boolean }) => (flag ? { a: 1 } : { b: "ok" })) },
  loaded: data<{ a: number } | { b: string }>,
})
void validUnion
// @ts-expect-error starting data with an extra field is rejected
machine({ state: "loaded", data: { id: 1, leaked: true } }, { loaded: data<{ id: number }> })

const doorway = machine("shut", { shut: { open: "ajar", lock: to("shut") }, ajar: data<string> })
const doorman = actor(doorway)
declare const either: "open" | "lock"
// @ts-expect-error open needs its data, even when the name could also be lock
doorman.attempt(either)
// @ts-expect-error open needs its data, even when the name could also be lock
doorman.can(either)
declare const message: { type: "open"; data: string } | { type: "lock"; data?: undefined }
// @ts-expect-error the pair could mix one event's name with another's data
doorman.attempt(message.type, message.data)
doorman.attempt(message)
doorman.can(message)
// The event's type picks the route, whatever other fields the event carries.
const crossed: "ajar" = doorway.step("shut", {
  type: "open",
  data: "wide",
  state: "lock",
} as const).state
void crossed

declare const start: "text" | "count"
const typed = { text: data<string>, count: data<number> }
// @ts-expect-error data for one state cannot start another
machine({ state: start, data: "text" }, typed)
// @ts-expect-error data for one state cannot start another
machine({ initial: { state: start, data: "text" }, states: typed })
declare const lamp: "off" | "on"
machine(lamp, { off: { flip: "on" }, on: { flip: "off" } })

const pair = data<readonly [number, string]>
// @ts-expect-error a tuple needs every element
machine("none", { none: { set: to("pair", () => [1]) }, pair })
// @ts-expect-error a tuple has no extra elements
machine("none", { none: { set: to("pair", () => [1, "a", 2]) }, pair })
// @ts-expect-error a tuple keeps its order
machine("none", { none: { set: to("pair", () => ["a", 1]) }, pair })
machine("none", { none: { set: to("pair", () => [1, "a"]) }, pair })

declare const partial: { kind: "a" } | { other: "b" }
// @ts-expect-error a member without the field would have no handler
match(partial, { by: "kind", match: { a: () => 1 } })
declare const loose: { kind?: "a" }
// @ts-expect-error an absent field would have no handler
match(loose, { by: "kind", match: { a: () => 1 } })
declare const open: { kind: `a-${string}` }
// @ts-expect-error a pattern has no finite set of handlers
match(open, { by: "kind", match: {} })

const mixed = data<{ name: string; id: number } | { id: number }>
machine("idle", {
  busy: on(mixed, { load: task({ input: "id", done: "idle", fail: "idle" }) }),
  idle: { start: "busy" },
})
machine("idle", {
  // @ts-expect-error a service cannot read a field that some data lacks
  busy: on(mixed, { load: task({ input: "name", done: "idle", fail: "idle" }) }),
  idle: { start: "busy" },
})
const absent = data<{ name: string } | null>
machine("idle", {
  // @ts-expect-error null has no fields
  busy: on(absent, { load: task({ input: "name", done: "idle", fail: "idle" }) }),
  idle: { start: "busy" },
})

const untyped = machine("idle", { idle: { put: "held" }, held: data<any> })
actor(untyped).view.send.put?.({ any: "value" })

// A machine without services starts without options, even when it is declared in the call.
actor(machine("off", { off: { flip: "on" }, on: { flip: "off" } })).view.send.flip()
// @ts-expect-error the lookup task has no implementation
actor(machine("busy", { busy: { lookup: task({ done: "idle", fail: "idle" }) }, idle: {} }))

const reader = machine("empty", {
  empty: { load: "open" },
  open: on(data<string>, { close: "empty" }),
})
declare const page: ViewOf<typeof reader>
const words: string | number = page.match({ empty: () => 0, open: ({ data }) => data.trim() })
void words
// @ts-expect-error the open state has no handler
page.match({ empty: () => 0 })
// @ts-expect-error the empty state has no handler, whatever the other handlers read
page.match({ open: ({ data }) => data })
// @ts-expect-error a handler receives the view of its state
page.match({ empty: () => 0, open: (count: number) => count })
// @ts-expect-error undefined handles nothing
page.match({ empty: () => 0, open: undefined })
// @ts-expect-error a state the machine does not have
page.match({ empty: () => 0, open: () => 1, shut: () => 2 })
if (page.state === "empty") {
  // A handler for a state that narrowing ruled out still knows its data.
  page.match({ empty: () => 0, open: ({ data }) => data.length })
  // @ts-expect-error the current state has no handler
  page.match({ open: () => 1 })
}
// @ts-expect-error a state the machine does not have
page.is("shut")

const finder = machine("idle", {
  idle: { search: "busy" },
  busy: on(data<string>, { lookup: task({ done: "idle", fail: "idle" }) }),
})
// @ts-expect-error the lookup task has no implementation
actor(finder, {})
// @ts-expect-error a valid option does not replace the missing tasks
actor(finder, { run: "observed" })
// @ts-expect-error the option is named tasks
actor(finder, { task: { lookup: async () => {} } })
const office = machine("open", {
  open: { finder: child(finder), load: task({ done: "open", fail: "open" }) },
})
// @ts-expect-error the child still needs its own tasks
actor(office, { tasks: { load: async () => {} } })
actor(office, {
  tasks: { load: async () => {} },
  children: { finder: { tasks: { lookup: async (query) => void query.trim() } } },
  onError: (cause) => {
    // @ts-expect-error a cause is unknown until checked
    void cause.message
  },
})

// Shared events may name a member of their group. A state's own event still may not name the state.
type Door = {
  state: { shut: void; ajar: void; wide: void }
  event: { push: void; reset: void; pull: void }
}
const pushed = { ajar: { push: "wide" }, wide: {} } as const
const gate = machine<Door>()({
  initial: "shut",
  states: { shut: { push: "ajar" }, open: group(pushed, { reset: "ajar", pull: "shut" }) },
})
gate.next.push().next.reset().next.pull()
const hatch = machine("shut", {
  shut: { push: "open" },
  open: nest("ajar", pushed)({ reset: "ajar", restart: "open", pull: "shut" }),
})
hatch.next.push().next.reset().next.restart().next.pull()
machine("shut", {
  shut: { push: "ajar" },
  // @ts-expect-error say stay() or to("ajar")
  open: group({ ajar: { push: "ajar" } }, { pull: "shut" }),
})
machine<Door>()({
  initial: "shut",
  states: {
    shut: { push: "ajar" },
    // @ts-expect-error a contract rejects it too
    open: group({ ajar: { push: "ajar", reset: "wide" }, wide: {} }, { pull: "shut" }),
  },
})

// Every state needs an edge from a state that an actor can be in.
// @ts-expect-error nothing enters never
machine("idle", { idle: { go: "done" }, done: {}, never: {} })
machine("idle", {
  idle: { go: "done" },
  done: {},
  // @ts-expect-error its only edge leaves from itself
  lost: { retry: to("lost"), go: "done" },
})
machine("idle", {
  idle: { go: "done" },
  done: {},
  // @ts-expect-error the two states lead only to each other
  lost: { go: "found" },
  // @ts-expect-error the two states lead only to each other
  found: { go: "lost" },
})
machine<{ state: { idle: void; done: void; never: void }; event: { go: void } }>()({
  initial: "idle",
  // @ts-expect-error an explicit contract follows the same edges
  states: { idle: { go: "done" }, done: {}, never: {} },
})
machine("closed", {
  closed: { open: "door" },
  // @ts-expect-error a group is entered through its initial leaf only
  door: nest("ajar", { ajar: { push: "wide" }, wide: {}, stuck: {} })({ close: "closed" }),
})
machine("closed", {
  closed: { open: "ajar" },
  // @ts-expect-error a shared event leaves the group, and no event leads to stuck
  door: group({ ajar: {}, stuck: {} }, { close: "closed" }),
})
machine<Door>()({
  initial: "shut",
  // @ts-expect-error nothing opens the door wide
  states: { shut: { push: "ajar" }, open: group({ ajar: {}, wide: {} }, { pull: "shut" }) },
})
machine<Door>()({
  initial: "shut",
  starts: ["wide"],
  states: { shut: { push: "ajar" }, open: group({ ajar: {}, wide: {} }, { pull: "shut" }) },
})
machine("ajar", { open: group({ ajar: {}, wide: {} }, { push: "wide", reset: "ajar" }) })

// Each kind of edge counts, and so does each branch of a choice.
const errand = machine("open", { open: { finish: "done", drop: "lost" }, done: {}, lost: {} })
machine("idle", {
  idle: {
    name: "named",
    map: to("mapped", () => {}),
    pick: [to("first", (_, n: number) => (n > 1 ? undefined : skip)), "second"],
    ask: "asked",
  },
  named: { wait: after(5, "waited") },
  mapped: { rule: when(() => true, "ruled") },
  first: { load: task(data<number>, { done: "done", fail: "failed" }) },
  second: {
    rate: task(data<"high" | "low">, { match: { high: "high", low: "low" }, fail: "failed" }),
  },
  asked: { feed: watch<"on" | "off">()({ match: { on: "on", off: "off" }, fail: "cut" }) },
  waited: { run: child(errand, { done: { done: "ran", lost: "dropped" } }) },
  ruled: { both: join({ a: [errand, "done"] }, "joined") },
  done: {},
  failed: {},
  high: {},
  low: {},
  on: {},
  off: {},
  cut: {},
  ran: {},
  dropped: {},
  joined: { back: history("tabs"), enter: "menu" },
  tabs: nest("left", { left: {}, right: {} })(),
  menu: nest("top", { top: { down: "sub" }, sub: nest("one", { one: {} })() })({ quit: "gone" }),
  gone: {},
})
declare const side: "left" | "right"
machine("idle", { idle: { go: to(side, () => {}) }, left: {}, right: {} })
machine(side, { left: {}, right: {} })
// A table with open names cannot list its dead states.
declare const rooms: Record<`room-${number}`, { leave: "hall" }>
machine("hall", { hall: {}, ...rooms })

// An actor or a saved snapshot can start in a state that no event enters.
const imported = machine({
  initial: "blank",
  starts: ["imported"],
  states: { blank: { type: "draft" }, imported: { review: "checked" }, checked: {}, draft: {} },
})
actor(imported, { initial: "imported" })
machine({
  initial: "blank",
  starts: ["archive"],
  states: { blank: {}, archive: nest("closed", { closed: { open: "read" }, read: {} })() },
})
machine({
  initial: "blank",
  starts: ["imported"],
  // @ts-expect-error starts covers only the states it names
  states: { blank: {}, imported: {}, never: {} },
})
machine({
  initial: "blank",
  // @ts-expect-error starts names states of the table
  starts: ["import"],
  states: { blank: { go: "imported" }, imported: {} },
})
