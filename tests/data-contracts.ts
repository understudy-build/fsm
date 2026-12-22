import * as f from "../src/index.js"
import { child, position } from "../src/compose.js"
import { emit, type OutputOf } from "../src/workflow.js"
import * as persist from "../src/persist.js"
import { simulate } from "../src/verify.js"
import { object, string } from "valibot"

// A state of unknown data hides neither the outputs nor the refusals of the other edges.
const inbox = f.machine("idle", {
  idle: {
    put: "held",
    copy: f.to("held", (): unknown => 1),
    ring: f.to("done", () => emit(undefined, "rang")),
    drop: f.to("done", () => f.refuse("busy")),
  },
  held: f.state<unknown>(),
  done: {},
})
export const reason: f.ReasonOf<typeof inbox> = "busy"
export const output: OutputOf<typeof inbox> = "rang"
f.actor(inbox, { onOutput: (item) => item satisfies "rang" })
// @ts-expect-error the machine emits
f.actor(inbox)

// An event shared by several edges carries only data that each destination can store.
f.machine("a", {
  // @ts-expect-error go may carry no data
  a: { go: "text", next: "b" },
  b: { go: "maybe" },
  text: f.state<string>(),
  maybe: f.state<string | undefined>(),
})
f.machine("a", {
  // @ts-expect-error go may carry a string
  a: { go: "nothing", next: "b" },
  b: { go: "maybe" },
  nothing: f.state<undefined>(),
  maybe: f.state<string | undefined>(),
})

// A result that no mapper touched is data, so a refusal has to fit the destination too.
f.machine("due", {
  // @ts-expect-error a refusal is not a number
  due: { pay: f.task<number | f.Refusal<"no">>()({ done: "paid", fail: "due" }) },
  paid: f.state<number>(),
})

// Untyped data enters only a state that promises nothing about it.
const parse = (): any => JSON.parse("{}")
f.machine("idle", {
  idle: { load: f.to("ready", parse), note: f.to("ready", () => emit(parse(), 1)) },
  ready: f.state<unknown>(),
})
f.machine("idle", {
  idle: { load: f.to("ready", parse), count: f.to("ready", () => 1), clear: f.to("ready", () => {}) },
  ready: f.state<any>(),
})
f.machine("idle", {
  // @ts-expect-error decode untyped data first
  idle: { load: f.to("ready", parse) },
  ready: f.state<{ n: number }>(),
})
f.machine("idle", {
  // @ts-expect-error an output does not make the data typed
  idle: { load: f.to("ready", () => emit(parse(), 1)) },
  ready: f.state<{ n: number }>(),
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
  ready: f.state<readonly string[]>(),
})
f.machine("idle", {
  // @ts-expect-error the state lets its readers change the list
  idle: { load: f.to("ready", () => names) },
  ready: f.state<string[]>(),
})

// A direct transition stores its data as it arrives, so it takes only the fields of its state.
type Article = { title: string; kind?: "news"; author?: { name: string } }
const article = { title: "Field notes", secret: 1 }
declare const clean: Article
const page = f.state<Article>()
const doc = f.machine("idle", {
  idle: { open: "page", copy: f.to("page", (_, { title }: Article) => ({ title })) },
  page: page({ open: f.to("page"), edit: f.stay(), close: "idle" }),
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
    mapped: f.task<Article>()({ done: f.to("page", (_, { title }) => ({ title })), fail: "busy" }),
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
const shapes = f.machine("idle", { idle: { draw: "drawn" }, drawn: f.state<Shape>() })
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
  held: f.state<Money>(),
  listed: f.state<ReadonlyMap<string, number>>(),
})
wallet.next.pay(new Price(1))
wallet.next.index(new Map([["a", 1]]))

// A schema decides what happens to the other fields.
const parsed = f.machine("idle", {
  idle: { open: "page" },
  page: f.schema(object({ title: string() }))({ edit: f.stay() }),
})
parsed.next.open(article).next.edit(article)
parsed.next.open(article)
f.actor(parsed).view.send.open?.(article)
