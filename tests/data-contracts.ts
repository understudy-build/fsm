import { object, pipe, string, transform, unknown } from "valibot"

import { child, position } from "../src/compose.js"
import * as f from "../src/index.js"
import * as persist from "../src/persist.js"
import { simulate } from "../src/verify.js"
import { emit, type OutputOf } from "../src/workflow.js"

// A state of unknown data hides neither the outputs nor the refusals of the other edges.
const inbox = f.machine("idle", {
  idle: {
    put: "held",
    copy: f.to("held", (): unknown => 1),
    ring: f.to("done", () => emit(undefined, "rang")),
    drop: f.to("done", () => f.refuse("busy")),
  },
  held: f.data<unknown>,
  done: {},
})
export const reason: f.ReasonOf<typeof inbox> = "busy"
export const output: OutputOf<typeof inbox> = "rang"
f.actor(inbox, { onOutput: (item) => item satisfies "rang" })
// A mapper decides at once. A promise would be stored as the data, and a refusal in it would not count.
export const waits = f.machine("idle", {
  // @ts-expect-error a mapper cannot wait for its data
  idle: { go: f.to("full", async (_, id: string) => ({ id })) },
  full: {},
})
export const refusesLate = f.machine("idle", {
  // @ts-expect-error a mapper cannot wait for a refusal
  idle: { go: f.to("full", async () => f.refuse("no")) },
  full: {},
})
export const mayWait = f.machine("idle", {
  // @ts-expect-error a mapper cannot wait in some cases only
  idle: { go: f.to("full", (_, id: string) => (id ? { id } : Promise.resolve({ id }))) },
  full: {},
})
export const waitsBeside = f.machine("idle", {
  // @ts-expect-error another route that gives the state an object does not let a promise in
  idle: { go: f.to("full", async () => f.refuse("no")), other: f.to("full", () => ({})) },
  full: {},
})
export const waitsOpenly = f.machine("idle", {
  idle: {
    // @ts-expect-error a value with an open `then` does not hide the promise beside it
    go: f.to("full", (): Promise<number> | { then: (step: any) => void } => Promise.resolve(1)),
  },
  full: {},
})
// Data with a method of that name is no promise.
declare const plan: () => { then: (step: string) => string }
export const planned = f.machine("idle", { idle: { go: f.to("full", plan) }, full: {} })
// Data of an open type can be anything, also under that name.
export const timeline = <T extends number>(read: () => { then: T }) =>
  f.machine("idle", { idle: { go: f.to("full", read) }, full: {} })
export const edited = <T>(edit: () => T) =>
  f.machine("idle", {
    idle: { go: f.to("full", (): unknown => 1) },
    full: { edit: f.stay(edit) },
  })
export const waitsForAny = <T>(value: T) =>
  f.machine("idle", {
    // @ts-expect-error a promise of an open type is still a promise
    idle: { go: f.to("full", async () => value) },
    full: {},
  })
// A contract that declares a promise, or unknown data, stores one.
export const declared = f.machine<{
  state: { idle: void; full: Promise<number>; any: unknown }
  event: { go: void; keep: void }
}>()({
  initial: "idle",
  states: {
    idle: { go: f.to("full", async () => 1), keep: f.to("any", async () => 1) },
    full: {},
    any: {},
  },
})
// A schema takes unknown input, so a promise reaches it, and it can refuse what it gets.
const checked = f.machine("idle", {
  idle: { go: f.to("full", async () => 1) },
  full: f.schema(pipe(unknown(), transform(Number))),
})
export const refused = checked.next.go().status === "refused"

// @ts-expect-error the machine emits
f.actor(inbox)

// An event shared by several edges carries only data that each destination can store.
f.machine("a", {
  // @ts-expect-error go may carry no data
  a: { go: "text", next: "b" },
  b: { go: "maybe" },
  text: f.data<string>,
  maybe: f.data<string | undefined>,
})
f.machine("a", {
  // @ts-expect-error go may carry a string
  a: { go: "nothing", next: "b" },
  b: { go: "maybe" },
  nothing: f.data<undefined>,
  maybe: f.data<string | undefined>,
})

// A result that no mapper touched is data, so a refusal has to fit the destination too.
f.machine("due", {
  // @ts-expect-error a refusal is not a number
  due: { pay: f.task(f.data<number | f.Refusal<"no">>, { done: "paid", fail: "due" }) },
  paid: f.data<number>,
})

// Untyped data enters only a state that promises nothing about it.
const parse = (): any => JSON.parse("{}")
f.machine("idle", {
  idle: { load: f.to("ready", parse), note: f.to("ready", () => emit(parse(), 1)) },
  ready: f.data<unknown>,
})
f.machine("idle", {
  idle: {
    load: f.to("ready", parse),
    count: f.to("ready", () => 1),
    clear: f.to("ready", () => {}),
  },
  ready: f.data<any>,
})
f.machine("idle", {
  // @ts-expect-error decode untyped data first
  idle: { load: f.to("ready", parse) },
  ready: f.data<{ n: number }>,
})
f.machine("idle", {
  // @ts-expect-error an output does not make the data typed
  idle: { load: f.to("ready", () => emit(parse(), 1)) },
  ready: f.data<{ n: number }>,
})
const untyped = f.machine<{ state: { empty: void; full: any }; event: { put: void } }>()({
  initial: { state: "full", data: { a: 1 } },
  starts: ["empty"],
  states: { empty: { put: f.to("full", () => 1) }, full: {} },
})
// @ts-expect-error untyped data needs a schema
persist.snapshot(untyped)

// A list keeps the mutability that its state declares, at every depth.
declare const names: readonly string[]
f.machine("idle", {
  idle: { load: f.to("ready", () => names), add: f.to("ready", () => [...names, "Ada"]) },
  ready: f.data<readonly string[]>,
})
f.machine("idle", {
  // @ts-expect-error the state lets its readers change the list
  idle: { load: f.to("ready", () => names) },
  ready: f.data<string[]>,
})

// A direct transition stores its data as it arrives, so it takes only the fields of its state.
type Article = { title: string; kind?: "news"; author?: { name: string } }
const article = { title: "Field notes", secret: 1 }
declare const clean: Article
const page = f.data<Article>
const doc = f.machine("idle", {
  idle: { open: "page", copy: f.to("page", (_, { title }: Article) => ({ title })) },
  page: f.on(page, { open: f.to("page"), edit: f.stay(), close: "idle" }),
})
doc.next.open(clean)
doc.next.open({ title: "", kind: "news", author: { name: "" } })
// A mapper selects the fields, so its event can carry more.
doc.next.copy(article)
// @ts-expect-error the page would store secret
doc.next.open(article)
// @ts-expect-error a literal cannot hold a field too many, at any depth
doc.next.open({ title: "", author: { name: "", secret: 1 } })
const opened = doc.next.open(clean)
opened.next.open(clean).next.edit(clean)
// @ts-expect-error a new visit would store secret
opened.next.open(article)
// @ts-expect-error the same visit would store secret
opened.next.edit(article)
f.actor(doc).attempt("edit", clean)
// @ts-expect-error the same visit would store secret
f.actor(doc).attempt("edit", article)
doc.step("idle", { type: "open", data: clean })
doc.step("idle", { type: "copy", data: article })
// @ts-expect-error the page would store secret
doc.step("idle", { type: "open", data: article })

declare const message: f.EventOf<typeof doc>
declare const saved: f.StateOf<typeof doc>
doc.attempt(saved, message)
doc.can(saved, message)
doc.attempt("idle", { type: "copy", data: article })
// @ts-expect-error the page would store secret
doc.attempt("idle", { type: "open", data: article })
// @ts-expect-error the page would store secret
doc.can("idle", { type: "open", data: article })

const reader = f.actor(doc)
const { send } = reader.view
send.open?.(clean)
send.open?.({ title: "", kind: "news" })
// @ts-expect-error the page would store secret
send.open?.(article)
if (reader.view.is("idle")) reader.view.send.copy(article)
reader.attempt(message)
reader.attempt("open", clean)
reader.attempt("close")
// @ts-expect-error the page would store secret
reader.attempt("open", article)
// @ts-expect-error the page would store secret
reader.attempt({ type: "open", data: article })
// @ts-expect-error the page would store secret
reader.can("open", article)
// @ts-expect-error the page would store secret
simulate(doc).send("open", article)
const cursor = position(doc)
// @ts-expect-error the page would store secret
if (cursor.is("idle")) cursor.next.open(article)
// A send still works as a callback.
export const onOpen: ((article: Article) => void) | undefined = send.open
export const onClose: (() => void) | undefined = send.close

f.machine({ state: "page", data: clean }, { page })
f.machine({ state: "page", data: { title: "", kind: "news" } }, { page })
// @ts-expect-error the page would start with secret
f.machine({ state: "page", data: article }, { page })
// @ts-expect-error the page would start with secret
f.machine({ initial: { state: "page", data: article }, states: { page } })
f.machine<{ state: { page: Article }; event: {} }>()({
  // @ts-expect-error the page would start with secret
  initial: { state: "page", data: article },
  states: { page: {} },
})
f.actor(doc, { initial: { state: "page", data: clean } })
f.actor(doc, { initial: saved })
// @ts-expect-error the page would start with secret
f.actor(doc, { initial: { state: "page", data: article } })

const load = f.machine("busy", {
  busy: {
    raw: f.task({ done: "page", fail: "busy" }),
    mapped: f.task(f.data<Article>, {
      done: f.to("page", (_, { title }) => ({ title })),
      fail: "busy",
    }),
  },
  page,
})
const fetchClean = async () => clean
const fetchArticle = async () => article
f.actor(load, { tasks: { raw: fetchClean, mapped: fetchArticle } })
f.actor(load, { tasks: { raw: async () => ({ title: "", kind: "news" }), mapped: fetchClean } })
// @ts-expect-error the page would store secret
f.actor(load, { tasks: { raw: fetchArticle, mapped: fetchClean } })
load.next["mapped.done"](article)
// @ts-expect-error the page would store secret
load.next["raw.done"](article)
const parent = f.machine("open", { open: { job: child(load) } })
// @ts-expect-error the child's page would store secret
f.actor(parent, { children: { job: { tasks: { raw: fetchArticle, mapped: fetchClean } } } })

// A union takes the fields of one member at a time.
type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number }
declare const circle: { kind: "circle"; radius: number }
declare const both: { kind: "circle"; radius: number; side: number }
const shapes = f.machine("idle", { idle: { draw: "drawn" }, drawn: f.data<Shape> })
shapes.next.draw(circle)
// @ts-expect-error side belongs to a square
shapes.next.draw(both)

// A type with methods accepts any subtype.
class Money {
  constructor(readonly amount: number) {}
  format() {
    return String(this.amount)
  }
}
class Price extends Money {
  readonly currency = "EUR"
}
const wallet = f.machine("empty", {
  empty: { pay: "held", index: "listed" },
  held: f.data<Money>,
  listed: f.data<ReadonlyMap<string, number>>,
})
wallet.next.pay(new Price(1))
wallet.next.index(new Map([["a", 1]]))

// A schema decides what happens to the other fields.
const parsed = f.machine("idle", {
  idle: { open: "page" },
  page: f.on(f.schema(object({ title: string() })), { edit: f.stay() }),
})
const openedArticle = parsed.next.open(article)
if (openedArticle.status === "accepted") openedArticle.next.edit(article)
f.actor(parsed).view.send.open?.(article)

const reading = f.schema(pipe(string(), transform(Number)))

// The event supplies the schema input. Both the service and its override see the parsed reading.
export const report = f.machine("idle", {
  idle: { submit: "sending" },
  sending: f.on(reading, {
    send: f.run(async (value) => ({ receipt: value.toFixed() }), { done: "sent", fail: "idle" }),
  }),
  sent: f.on(f.discard, { back: "idle" }),
})
const submitted = report.next.submit("0010")
if (submitted.status === "accepted") submitted.data.toFixed()
// @ts-expect-error the parsed number cannot bypass the schema
report.next.submit(10)
// @ts-expect-error an override never receives the raw text
f.actor(report, { tasks: { send: async (value: string) => ({ receipt: value }) } })

// A direct reply supplies the input to its destination, even when it stays in place.
const meter = f.machine("off", {
  off: { start: "starting" },
  starting: { load: f.task({ done: f.to("live"), fail: "off" }) },
  live: f.on(reading, { refresh: f.task({ done: f.stay(), fail: "off" }) }),
})
const live = meter.next.start().next["load.done"]("0010")
if (live.status !== "accepted") throw Error()
const refreshed = live.next["refresh.done"]("0002")
if (refreshed.status === "accepted") refreshed.data.toFixed()
// @ts-expect-error load resolves to the schema input
meter.next.start().next["load.done"](10)
// @ts-expect-error refresh sends a new reading through the same parser
live.next["refresh.done"](2)
const run = simulate(meter)
run.send("start")
// @ts-expect-error a simulated task supplies the same raw input as a real one
run.job("load").resolve(10)
f.actor(meter, { tasks: { load: async () => "10", refresh: async (amount) => amount.toFixed() } })
// @ts-expect-error the service cannot return the stored value directly
f.actor(meter, { tasks: { load: async () => 10, refresh: async (amount) => amount.toFixed() } })

// Although the current string fits the schema, no reply carries that string implicitly.
const pending = f.data<string>
f.machine("off", {
  off: { start: "pending" },
  // @ts-expect-error the task result is a number
  pending: f.on(pending, { load: f.task(f.data<number>, { done: "ready", fail: "off" }) }),
  ready: reading,
})
f.machine("off", {
  off: { start: "pending" },
  // @ts-expect-error an arbitrary error needs decoding before it can enter a string schema
  pending: f.on(pending, { load: f.task({ done: "off", fail: "ready" }) }),
  ready: reading,
})
f.machine("off", {
  off: { start: "pending" },
  // @ts-expect-error a timer carries no reading
  pending: f.on(pending, { tick: f.after(10, f.to("ready")) }),
  ready: reading,
})

const inferredReceipt = f.machine("saving", {
  saving: { save: f.run(async () => "receipt", { done: "saved", fail: "failed" }) },
  saved: {},
  failed: {},
})
// @ts-expect-error a persisted service result needs a decoder for stored data
persist.snapshot(inferredReceipt)
persist.snapshot(inferredReceipt, { states: { saved: string() } })

const byCity = f.machine("idle", {
  idle: { search: "loading" },
  loading: {
    read: f.run(async (city: string) => city.length, { input: "city", done: "done", fail: "idle" }),
  },
  done: f.discard,
})
// @ts-expect-error an inferred service parameter still needs a decoder when restoring loading
persist.snapshot(byCity)
persist.snapshot(byCity, { states: { loading: object({ city: string() }) } })

const noReceipt = f.machine("saving", {
  saving: { write: f.run(async () => {}, { done: "saved", fail: "failed" }) },
  saved: {},
  failed: {},
})
persist.snapshot(noReceipt)

f.machine<{ state: { saving: void; saved: void }; event: { restore: string } }>()({
  initial: "saving",
  states: {
    saving: {
      // @ts-expect-error a public event cannot put a string into a state inferred from a void result
      restore: "saved",
      write: f.run(async () => {}, { done: "saved", fail: "saving" }),
    },
    saved: {},
  },
})
