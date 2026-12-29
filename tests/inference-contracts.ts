import { check, pipe, string, unknown } from "valibot"

import { account, type Permissions } from "../examples/account.js"
import { search as city } from "../examples/city.js"
import { search } from "../examples/search.js"
import { batch, deadline, debounce, watch } from "../src/activities.js"
import { child, join } from "../src/compose.js"
import * as f from "../src/index.js"
import { simulate } from "../src/verify.js"
import { emit, waitFor, when, type OutputOf } from "../src/workflow.js"
import { report } from "./data-contracts.js"
import {
  combined,
  direct,
  directory,
  either,
  guardedLookup,
  inventory,
  places,
  sequence,
  titles,
  unchecked,
} from "./default-contracts.js"
import { lookupByKey, searchBy } from "./generic-contracts.js"

// These assertions run against both the authored machines and their emitted declarations.
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
declare function same<A, B>(yes: Same<A, B>): void

// With no selector, the parameter itself flows through every entry into loading.
type Place = { place: string }
same<f.InputOf<typeof direct, "loading">, string>(true)
same<f.DataOf<typeof direct, "loading">, string>(true)
same<f.TaskOf<typeof direct, "lookup">, f.Task<string, Place>>(true)
same<f.DataOf<typeof direct, "ready">, Place>(true)
same<f.DataOf<typeof direct, "failed">, undefined>(true)
const loading = direct.next.search("Paris").next.search("Lyon")
same<typeof loading.data, string>(true)
const ready = loading.next["lookup.done"]({ place: "Fourvière" })
same<typeof ready.data, Place>(true)
ready.next.search("Nantes")
// @ts-expect-error re-entry still requires the service parameter
loading.next.search()
// @ts-expect-error an input record requires a named selector
direct.next.search({ city: "Paris" })
const failed = loading.next["lookup.fail"](new Error())
same<typeof failed.data, undefined>(true)
failed.next.search("Paris")
// @ts-expect-error a retry still needs a city
failed.next.search()

const app = f.actor(direct)
declare const overrides: Record<string, any>
// @ts-expect-error a map with arbitrary keys cannot guarantee valid task names
f.actor(direct, { tasks: overrides })
same<f.EventOf<typeof app>, { readonly type: "search"; readonly data: string }>(true)
// A generic event can be forwarded intact, including its data.
function relay<E extends f.EventOf<typeof app>>(event: E) {
  if (app.can(event)) app.attempt(event)
}
relay({ type: "search", data: "Lyon" })
const sent = app.view.send.search("Lyon")
type Reply = Awaited<typeof sent.tasks.lookup>
same<Extract<Reply, { status: "done" }>["value"], Place>(true)
same<Extract<Reply, { status: "failed" }>["error"], unknown>(true)
same<Awaited<typeof sent.settled>["lookup"], Reply>(true)
const result = waitFor(app, "ready")
same<Awaited<typeof result>["data"], Place>(true)
// @ts-expect-error the public actor cannot accept a service reply
app.attempt("lookup.done", { place: "Fourvière" })
// @ts-expect-error the actor requires a city
app.view.send.search(1)

// A service that receives all the state data supplies it to both nested mappers.
type Order = { id: string; total: number }
const charge = async (order: Order) => ({ receipt: order.id })
const checkout = f.machine("idle", {
  idle: { submit: "paying" },
  paying: {
    charge: f.run(charge, {
      done: f.to("paid", (order, result) => {
        same<typeof order, Order>(true)
        same<typeof result, { receipt: string }>(true)
        return { total: order.total, receipt: result.receipt }
      }),
      fail: f.to("declined", (order, error) => {
        same<typeof order, Order>(true)
        same<typeof error, unknown>(true)
        return { id: order.id, message: String(error) }
      }),
    }),
  },
  paid: {},
  declined: {},
})
same<f.InputOf<typeof checkout, "paying">, Order>(true)
same<f.DataOf<typeof checkout, "paid">, { readonly total: number; readonly receipt: string }>(true)
same<f.DataOf<typeof checkout, "declined">, { readonly id: string; readonly message: string }>(true)
// @ts-expect-error the mapper cannot weaken the data required by charge
checkout.next.submit({ id: "42" })

// Selecting one field changes the service input. The mapper still sees the entire order.
f.on(f.data<Order>, {
  edit: f.stay((order, total: number) => {
    same<typeof order, Order>(true)
    return { ...order, total }
  }),
  cancel: f.to("cancelled", (order) => {
    same<typeof order, Order>(true)
    return order.id
  }),
  lookup: f.run(async (id: string) => id.trim(), {
    input: "id",
    done: "paid",
    fail: f.to("declined", (order, error) => {
      same<typeof order, Order>(true)
      same<typeof error, unknown>(true)
      return order.total
    }),
  }),
})

// A mapper can forward unknown data or narrow it before reading it.
// The diagnostic for an untyped read must stay out of the route's public type.
const forward = f.to("copy", (value) => value)
same<Parameters<typeof forward.map>, [unknown, unknown]>(true)
same<ReturnType<typeof forward.map>, unknown>(true)
const trim = f.stay((value) => (typeof value === "string" ? value.trim() : ""))
same<ReturnType<typeof trim.map>, string>(true)
const present = f.to("copy", (value) => value ?? null)
same<ReturnType<typeof present.map>, NonNullable<unknown> | null>(true)

// Inline selectors read the parameter without erasing the other options.
same<f.TaskOf<typeof guardedLookup, "read">, f.Task<number, { id: number }>>(true)
same<f.DataOf<typeof guardedLookup, "ready">, { id: number }>(true)
const guarded = f.actor(guardedLookup).view.send.load!(1)
type GuardedReply = Awaited<typeof guarded.tasks.read>
same<Extract<GuardedReply, { status: "skipped" }>, f.Matched & { status: "skipped" }>(true)
same<Extract<Reply, { status: "skipped" }>, never>(true)
if (guarded.status === "accepted") {
  type Status = Awaited<typeof guarded.tasks.read>["status"]
  same<Status, "done" | "failed" | "cancelled" | "stopped" | "skipped">(true)
}

// Optional and absent parameters have different call signatures. Each match arm stores its variant.
inventory.next.check()
inventory.next.check("tea")
inventory.next.refresh()
// @ts-expect-error the optional SKU must still be a string
inventory.next.check(1)
// @ts-expect-error the cache service takes no input
inventory.next.refresh("tea")
same<f.DataOf<typeof inventory, "checking">, string | undefined>(true)
same<f.DataOf<typeof inventory, "refreshing">, undefined>(true)
type Available = f.DataOf<typeof inventory, "ready">
type Missing = f.DataOf<typeof inventory, "missing">
same<Available["type"], "available">(true)
same<Available["count"], number>(true)
same<Missing["type"], "missing">(true)
same<Missing["sku"], string>(true)

// With a selector, only the service receives the field. The state keeps the record.
type City = { city: string }
same<f.InputOf<typeof city, "loading">, City>(true)
same<f.DataOf<typeof city, "loading">, City>(true)
same<f.TaskOf<typeof city, "lookup">, f.Task<string, Place>>(true)
same<f.InputOf<typeof city, "ready">, Place>(true)
const run = simulate(city)
run.send("search", { city: "Paris" })
const job = run.job("lookup")
same<typeof job.input, string>(true)
job.resolve({ place: "Eiffel Tower" })
// @ts-expect-error the simulator receives the same record as the actor
run.send("search", "Paris")
// @ts-expect-error resolve takes the result, not the service parameter
job.resolve("Paris")

// An inline service supplies the raw reply. Its mapper supplies every entry into ready.
same<f.TaskOf<typeof titles, "lookup">, f.Task<string, { title: string }>>(true)
same<f.DataOf<typeof titles, "ready">, string>(true)
titles.next.restore("Lyon")
// @ts-expect-error restore takes the stored title, not the service reply
titles.next.restore({ title: "Lyon" })
// @ts-expect-error the service still returns a record before the mapper runs
titles.next.search("Lyon").next["lookup.done"]("Lyon")

// Only the service sees the selected field. The mapper can still use the whole record.
type Query = { city: string; page: number }
const results = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<Query>, {
    lookup: f.run(
      async (city) => {
        same<typeof city, string>(true)
        return { place: city.trim() }
      },
      {
        input: "city",
        done: {
          to: "ready",
          map: (query, result) => {
            same<typeof query, Query>(true)
            same<typeof result, Place>(true)
            // @ts-expect-error page belongs to the query
            void result.page
            return { kind: "found", page: query.page, place: result.place }
          },
        },
        fail: "idle",
      },
    ),
  }),
  ready: {},
})
same<f.TaskOf<typeof results, "lookup">, f.Task<string, Place>>(true)
same<
  f.DataOf<typeof results, "ready">,
  {
    readonly kind: "found"
    readonly page: number
    readonly place: string
  }
>(true)

// The same mapper gives the destination its data and the send its refusal and output.
function publish(_: unknown, title: string) {
  if (!title) return f.skip
  if (title === "locked") return f.refuse("locked")
  return emit({ title }, "published")
}
const posts = f.machine("draft", {
  draft: { publish: [f.to("live", publish), "empty"], restore: "live" },
  empty: {},
  live: f.on(f.returns(publish), {
    rename: f.stay(({ title }) => ({ title: title.trim() })),
  }),
})
same<f.DataOf<typeof posts, "live">, { readonly title: string }>(true)
same<f.ReasonOf<typeof posts>, "locked">(true)
same<OutputOf<typeof posts>, "published">(true)
posts.next.restore({ title: "Ada" })
// @ts-expect-error a refusal cannot enter the state through another event
posts.next.restore(f.refuse("locked"))
// @ts-expect-error only the emitted data can be restored
posts.next.restore(emit({ title: "Ada" }, "published"))

// Async results pass through intact, even when they contain decision objects.
const readDecision = async () => f.refuse("locked")
const received = f.machine("idle", {
  idle: { load: "reading" },
  reading: { read: f.run(readDecision, { done: "ready", fail: "idle" }) },
  ready: f.returns(readDecision),
})
same<f.DataOf<typeof received, "ready">, f.Refusal<"locked">>(true)
same<f.ReasonOf<typeof received>, never>(true)

// Parsing changes the service input. Discarding changes only the stored result.
type Receipt = { receipt: string }
same<f.InputOf<typeof report, "sending">, string>(true)
same<f.DataOf<typeof report, "sending">, number>(true)
same<f.TaskOf<typeof report, "send">, f.Task<number, Receipt>>(true)
same<f.DataOf<typeof report, "sent">, undefined>(true)
const submitted = f.actor(report).view.send.submit!("0010")
same<Extract<Awaited<typeof submitted.tasks.send>, { status: "done" }>["value"], Receipt>(true)

// A refusal travels with the send, including each way to await that send.
type Reason<T> = T extends { status: "refused"; reason: infer R } ? R : never
same<f.ReasonOf<typeof report>, f.Invalid<"sending">>(true)
same<Reason<typeof submitted>, f.Invalid<"sending">>(true)
same<Reason<Awaited<typeof submitted.tasks.send>>, f.Invalid<"sending">>(true)
same<Reason<Awaited<typeof submitted.settled>["send"]>, f.Invalid<"sending">>(true)

// Match reads the discriminant from the receiver. An accepted send also has a state.
declare const outcome: Awaited<typeof submitted.tasks.send>
const matched = submitted.match({
  otherwise: ({ status }) => {
    same<typeof status, "queued" | "stale">(true)
    return 0
  },
  accepted: ({ tasks, settled, state }) => {
    type Sent = Awaited<typeof tasks.send>
    same<Sent["status"], "done" | "failed" | "cancelled" | "stopped">(true)
    same<Awaited<typeof settled>["send"], Sent>(true)
    same<typeof state, "sending">(true)
    return state
  },
  refused({ reason, tasks, settled }) {
    same<typeof reason, f.Invalid<"sending">>(true)
    same<Awaited<typeof tasks.send>["status"], "refused">(true)
    same<Awaited<typeof settled>["send"]["reason"], typeof reason>(true)
    return reason.issues.at(0)?.message
  },
})
same<typeof matched, string | number | undefined>(true)
void submitted.match({
  accepted: async (step) => {
    const finished = waitFor(step, "sent")
    same<Awaited<typeof finished>["status"], "done" | "cancelled" | "stopped">(true)
    const task = await step.tasks.send
    // @ts-expect-error a task cannot report a schema refusal after the send was accepted
    task.match({ refused: () => false, otherwise: () => true })
    return task.match({
      done: ({ value }) => value.receipt,
      failed: () => null,
      cancelled: () => null,
      stopped: () => null,
    })
  },
  queued: (step) => {
    const finished = waitFor(step, "sent")
    same<Reason<Awaited<typeof finished>>, f.Invalid<"sending">>(true)
    same<Awaited<typeof step.tasks.send>["status"], typeof outcome.status>(true)
  },
  otherwise: () => {},
})
if (submitted.status === "refused") {
  const finished = waitFor(submitted, "sent")
  same<Awaited<typeof finished>["reason"], f.Invalid<"sending">>(true)
  // @ts-expect-error a refused send never starts its task
  void (await submitted.tasks.send).value
}
// @ts-expect-error queued and stale are missing
submitted.match({ accepted: () => 1, refused: () => 2 })
// @ts-expect-error unknown status names fail with a fallback too
submitted.match({ refused: () => 1, accepetd: () => 2, otherwise: () => 3 })
declare const handle: (() => string) | undefined
// @ts-expect-error every named handler has to be callable
submitted.match({ accepted: handle, otherwise: () => "not sent" })
// @ts-expect-error the fallback receives queued and stale sends as well as refusals
submitted.match({ accepted: () => 1, otherwise: ({ reason }) => reason })
const only = submitted.match({ otherwise: ({ status }) => status })
same<typeof only, typeof submitted.status>(true)
// @ts-expect-error a task outcome has no accepted status
outcome.match({ accepted: () => "sent", otherwise: () => "failed" })
const rendered = outcome.match({
  done: ({ value }) => value.receipt,
  refused: ({ reason }) => reason.issues.at(0)?.message,
  otherwise: (rest) => {
    same<typeof rest.status, "stopped" | "failed" | "cancelled" | "stale">(true)
    // @ts-expect-error done and refused were handled above
    void rest.value
    return rest.status
  },
})
same<typeof rendered, string | undefined>(true)
if (outcome.status === "done") {
  const receipt = outcome.match({ done: ({ value }) => value.receipt })
  same<typeof receipt, string>(true)
}
const screen = f.actor(report).view
const title = screen.match({
  sending: ({ data }) => data.toFixed(),
  otherwise: (rest) => {
    same<typeof rest.state, "idle" | "sent">(true)
    return rest.state
  },
})
same<typeof title, string>(true)

const arrival = waitFor(submitted, "sent")
same<Reason<Awaited<typeof arrival>>, f.Invalid<"sending">>(true)
const proposed = report.next.submit("10")
// @ts-expect-error a refusal has no parsed data
void proposed.data
if (proposed.status === "refused") {
  same<typeof proposed.reason.state, "sending">(true)
  same<typeof proposed.reason.issues, readonly f.Issue[]>(true)
  // @ts-expect-error a refusal has no next state
  void proposed.next
}
const back = report.step("sent", "back")
same<typeof back.status, "accepted">(true)

// Only destinations that a branch can enter contribute schema issues.
const form = f.machine("draft", {
  draft: {
    submit: f.to("saving", (_, title: string) => (title === "locked" ? f.refuse("locked") : title)),
    block: f.to("saving", () => f.refuse("locked")),
    preview: "preview",
    reset: f.stay(),
  },
  saving: f.on(f.schema(string()), { edit: f.stay(), back: "draft" }),
  preview: f.schema(string()),
})
same<f.ReasonOf<typeof form>, "locked" | f.Invalid<"saving"> | f.Invalid<"preview">>(true)
const save = form.next.submit("Title")
same<Reason<typeof save>, "locked" | f.Invalid<"saving">>(true)
same<Reason<ReturnType<typeof form.next.block>>, "locked">(true)
same<Reason<ReturnType<typeof form.next.reset>>, never>(true)
if (save.status === "accepted") {
  const edit = save.next.edit("Updated")
  same<Reason<typeof edit>, f.Invalid<"saving">>(true)
}

// JSON.parse returns any, so the schema can still reject the mapper's result.
const imported = f.machine("idle", {
  idle: { load: f.to("loaded", (_, raw: string) => JSON.parse(raw)) },
  loaded: f.schema(
    pipe(
      unknown(),
      check((value) => value != null),
    ),
  ),
})
same<f.ReasonOf<typeof imported>, f.Invalid<"loaded">>(true)
same<Reason<ReturnType<typeof imported.next.load>>, f.Invalid<"loaded">>(true)

// A declared domain reason does not replace the schema's own refusal.
const contract = f.machine<{
  state: { draft: void; saving: string }
  event: { submit: string }
  reason: "locked"
}>()({
  initial: "draft",
  states: {
    draft: {
      submit: f.to("saving", (_, title) => (title === "locked" ? f.refuse("locked") : title)),
    },
    saving: f.schema(string()),
  },
})
same<f.ReasonOf<typeof contract>, "locked" | f.Invalid<"saving">>(true)
const guardedSave = contract.step("draft", { type: "submit", data: "Title" })
same<Reason<typeof guardedSave>, "locked" | f.Invalid<"saving">>(true)

// Each service needs its own input. Either service can populate ready.
type Request = f.DataOf<typeof combined, "loading">
same<keyof Request, "city" | "user">(true)
same<Request["city"], string>(true)
same<Request["user"], number>(true)
same<Parameters<f.TaskOf<typeof combined, "log">>[0], Request>(true)
same<f.DataOf<typeof combined, "ready">, Place | { id: number }>(true)
same<f.DataOf<typeof either, "loading">, string | number>(true)
same<f.ReasonOf<typeof either>, "denied">(true)
same<Awaited<ReturnType<f.TaskOf<typeof sequence, "find">>>, { id: number }>(true)
same<f.DataOf<typeof unchecked, "ready">, unknown>(true)

// Both shared services apply to both leaves, including entry through the nested group.
const input = { city: "Paris", user: 1 }
const map = places.next.open(input)
const list = places.next.list(input)
same<typeof map.state, "screen.map">(true)
same<typeof list.state, "screen.list">(true)
same<typeof map.data.city, string>(true)
same<typeof list.data.user, number>(true)
same<f.TaskOf<typeof places, "lookup">, f.Task<string, Place>>(true)
// @ts-expect-error entering screen also enters the group that needs a city
places.next.open({ user: 1 })
// @ts-expect-error going directly to list still starts the profile service
places.next.list({ city: "Paris" })

// Child exits, joins and watch values supply data just like service results.
type Nearby = { place: string; distance: number }
const trip = f.machine("planning", {
  planning: {
    pick: child(city, { done: { ready: "selected" } }),
    nearby: watch<Nearby>()({ each: "selected" }),
    route: join({ from: [city, "ready"], to: [direct, "ready"] }, "planned"),
  },
  selected: {
    save: f.run(async (place: string) => place.trim(), {
      input: "place",
      done: "saved",
      fail: "planning",
    }),
  },
  saved: {},
  planned: {},
})
same<f.DataOf<typeof trip, "selected">, Place | Nearby>(true)
same<f.DataOf<typeof trip, "planned">, { readonly from: Place; readonly to: Place }>(true)
same<f.TaskOf<typeof trip, "save">, f.Task<string, string>>(true)

// A producer fixes the whole record, including fields the next service never reads.
type Contact = { id: number; email: string }
type Profile = { name: string }
same<f.InputOf<typeof directory, "loading">, Contact>(true)
same<f.DataOf<typeof directory, "loading">, Contact>(true)
same<f.TaskOf<typeof directory, "profile">, f.Task<number, Profile>>(true)
const found = directory.next
  .open("ada@example.org")
  .next["find.done"]({ id: 1, email: "ada@example.org" })
same<typeof found.data, Contact>(true)
const name = found.next["profile.done"]({ name: "Ada" })
same<typeof name.data, string>(true)
const resumed = f.actor(directory).view.send.resume!({ id: 1, email: "ada@example.org" })
same<Extract<Awaited<typeof resumed.tasks.profile>, { status: "done" }>["value"], Profile>(true)
// @ts-expect-error a public entry cannot drop the email
directory.next.resume({ id: 1 })
// @ts-expect-error the service accepts strings too, but find only produces numeric ids
directory.next.resume({ id: "1", email: "ada@example.org" })
// @ts-expect-error the mapper takes the raw service result
found.next["profile.done"]("Ada")

// A type parameter is still open when the factory's declarations are emitted.
const contacts = searchBy(async (contact: Contact) => ({
  id: String(contact.id),
  name: contact.email,
}))
same<f.DataOf<typeof contacts, "loading">, Contact>(true)
same<f.InputOf<typeof contacts, "ready">, { id: string; name: string }>(true)
// @ts-expect-error a generic service still requires the caller's full input
contacts.next.search({ id: 1 })

type Key = "home" | "work"
declare const read: (key: Key) => Promise<readonly Contact[]>
const addresses = lookupByKey(read)
same<f.DataOf<typeof addresses, "loading">, { key: Key }>(true)
same<f.DataOf<typeof addresses, "ready">, readonly Contact[]>(true)
same<f.TaskOf<typeof addresses, "read">, f.Task<Key, readonly Contact[]>>(true)
addresses.next.open({ key: "work" })
// @ts-expect-error inferring a named field must not widen its literal union
addresses.next.open({ key: "other" })

// Mappers keep data, refusals and outputs separate, even when several routes converge.
same<f.DataOf<typeof search, "loading">, { query: string; received: number }>(true)
same<
  f.DataOf<typeof search, "ready">,
  { readonly query: string; readonly hits: readonly string[] }
>(true)
same<f.DataOf<typeof search, "failed">["error"], "offline" | "timeout">(true)
same<f.ReasonOf<typeof search>, "empty" | "pending">(true)
same<OutputOf<typeof search>, { readonly type: "record"; readonly query: string }>(true)
type Account = f.DataOf<typeof account, "ready">
same<Account["profile"], { name: string }>(true)
same<Account["permissions"], Permissions>(true)
same<f.DataOf<typeof account, "failed">["reason"], "profile" | "permissions" | "timeout">(true)
same<f.ReasonOf<typeof account>, "current team">(true)

// A nested mapper waits for the inline service beside it.
const find = async (name: string): Promise<Place> => ({ place: name })
const nested = f.machine("idle", {
  idle: { search: "loading" },
  loading: f.on(f.data<string>, {
    lookup: f.run(async (name) => ({ place: name.trim() }), {
      done: f.to("ready", (from, found) => {
        same<typeof from, string>(true)
        same<typeof found, Place>(true)
        return { from, found }
      }),
      fail: "idle",
    }),
  }),
  ready: {},
})
same<f.DataOf<typeof nested, "ready">, { readonly from: string; readonly found: Place }>(true)

// Without a declaration, the parameter of the service types the mapper of either outcome.
const failing = f.machine("idle", {
  idle: { search: "loading" },
  loading: {
    lookup: f.run(find, {
      done: "ready",
      fail: f.to("failed", (from) => {
        same<typeof from, string>(true)
        return { from }
      }),
    }),
  },
  ready: {},
  failed: {},
})
same<f.DataOf<typeof failing, "failed">, { readonly from: string }>(true)

// A selected field is what the mapper of an undeclared state can read of its data.
f.run(find, {
  input: "city",
  done: f.to("ready", (from) => {
    same<typeof from.city, string>(true)
  }),
  fail: "failed",
})

// `match` reads the tag and each variant from an inline service.
const opened = f.machine("idle", {
  idle: { open: "loading" },
  loading: f.on(f.data<string>, {
    fetch: f.run(
      async (name): Promise<{ kind: "found"; rows: number } | { kind: "none" }> =>
        name ? { kind: "found", rows: name.length } : { kind: "none" },
      {
        by: "kind",
        match: { found: f.to("ready", (_, { rows }) => rows), none: f.to("idle", () => {}) },
        fail: "idle",
      },
    ),
  }),
  ready: {},
})
same<f.DataOf<typeof opened, "ready">, number>(true)

// A state without a declaration takes its data from the work that leads to it, in every kind of entry.
const undeclared = f.machine("idle", {
  idle: { search: "loading" },
  loading: { lookup: f.run(find, { done: "ready", fail: "idle" }) },
  ready: {
    rename: f.stay((data, place: string) => {
      same<typeof data, Place>(true)
      return { ...data, place }
    }),
    save: [f.to("saved", ({ place }) => (place ? place.length : f.skip)), "idle"],
    expire: f.after(
      10,
      f.to("saved", ({ place }) => place.length),
    ),
    settle: debounce(
      10,
      f.to("saved", ({ place }) => place.length),
    ),
    end: deadline(({ place }) => place.length, "idle"),
    skip: when(
      ({ place }) => place === "",
      f.to("saved", ({ place }) => place.length),
    ),
  },
  saved: {},
})
same<f.DataOf<typeof undeclared, "ready">, Place>(true)
same<f.DataOf<typeof undeclared, "saved">, number>(true)

// The data a machine starts with types its first state, and the work in it.
const seeded = f.machine(
  { state: "draft", data: { title: "", ids: ["a"] } },
  {
    draft: {
      edit: f.stay((data, title: string) => ({ ...data, title })),
      save: f.task(f.data<number>, {
        input: "title",
        done: f.to("saved", ({ title }, size) => ({ title, size })),
        fail: f.to("failed", ({ title }) => title),
      }),
      load: batch<number>()(({ ids }) => ids, {
        done: f.to("saved", ({ title }, items) => ({ title, size: items.length })),
        fail: f.to("failed", (_, { id }) => id),
      }),
    },
    saved: {},
    failed: {},
  },
)
same<f.DataOf<typeof seeded, "draft">, { title: string; ids: string[] }>(true)
same<f.TaskOf<typeof seeded, "save">, f.Task<string, number>>(true)
same<f.DataOf<typeof seeded, "failed">, string>(true)
const edited = seeded.next.edit("Field notes")
same<typeof edited.data.title, string>(true)
// @ts-expect-error the starting data does not hold a number as title
seeded.next.edit(1)

// Each distinct way to get the mapper of an undeclared state wrong.
f.machine("idle", {
  idle: { search: "loading" },
  loading: { lookup: f.run(find, { done: "ready", fail: "idle" }) },
  ready: {
    // @ts-expect-error the work supplies no such field
    save: f.to("idle", (data) => void data.city),
  },
})
f.machine("idle", {
  idle: { search: "loading" },
  loading: { lookup: f.run(find, { done: "ready", fail: "idle" }) },
  ready: {
    // @ts-expect-error the mapper reads other data than the work supplies
    save: f.to("idle", (data: { city: string }) => void data.city),
  },
})
f.machine("idle", {
  // @ts-expect-error nothing supplies data to idle
  idle: { open: f.to("ready", (data) => data.title) },
  ready: {},
})

// An inline selector reads the state that holds the watch or the children.
type Room = { id: string }
const rooms = f.machine("closed", {
  closed: { open: "open" },
  open: f.on(f.data<{ rooms: readonly Room[] }>, {
    beds: watch<number>()(({ rooms }) => rooms.map((room) => room.id), {
      each: f.stay(({ rooms }, { id, value }) => {
        same<typeof id, string>(true)
        same<typeof value, number>(true)
        return { rooms: rooms.filter((room) => room.id !== id) }
      }),
    }),
    lamps: child(f.machine("off", { off: { toggle: "on" }, on: {} })).each(({ rooms }) =>
      rooms.map((room) => room.id),
    ),
  }),
})
same<f.InputOf<typeof rooms, "open">, { rooms: readonly Room[] }>(true)
