import * as f from "../src/index.js"
import { emit, type OutputOf } from "../src/output.js"
import * as persist from "../src/persist.js"

// A state of unknown data hides neither the outputs nor the refusals of the other edges.
const inbox = f.machine("idle", {
  idle: {
    put: "held",
    copy: f.to("held", (): unknown => 1),
    ring: f.to("done", () => emit(undefined, "rang")),
    drop: f.to("done", () => f.refuse("busy")),
  },
  held: f.state<unknown>()({}),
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
  text: f.state<string>()({}),
  maybe: f.state<string | undefined>()({}),
})
f.machine("a", {
  // @ts-expect-error go may carry a string
  a: { go: "nothing", next: "b" },
  b: { go: "maybe" },
  nothing: f.state<undefined>()({}),
  maybe: f.state<string | undefined>()({}),
})

// A result that no mapper touched is data, so a refusal has to fit the destination too.
f.machine("due", {
  // @ts-expect-error a refusal is not a number
  due: { pay: f.task<number | f.Refusal<"no">>()({ done: "paid", fail: "due" }) },
  paid: f.state<number>()({}),
})

// Untyped data enters only a state that promises nothing about it.
const parse = (): any => JSON.parse("{}")
f.machine("idle", {
  idle: { load: f.to("ready", parse), note: f.to("ready", () => emit(parse(), 1)) },
  ready: f.state<unknown>()({}),
})
f.machine("idle", {
  idle: { load: f.to("ready", parse), count: f.to("ready", () => 1), clear: f.to("ready", () => {}) },
  ready: f.state<any>()({}),
})
f.machine("idle", {
  // @ts-expect-error decode untyped data first
  idle: { load: f.to("ready", parse) },
  ready: f.state<{ n: number }>()({}),
})
f.machine("idle", {
  // @ts-expect-error an output does not make the data typed
  idle: { load: f.to("ready", () => emit(parse(), 1)) },
  ready: f.state<{ n: number }>()({}),
})
const untyped = f.machine<{ state: { empty: void; full: any }; event: { put: void } }>()({
  initial: "full",
  data: { a: 1 },
  states: { empty: { put: f.to("full", () => 1) }, full: {} },
})
// @ts-expect-error untyped data needs a schema
persist.snapshot(untyped)

// A list keeps the mutability that its state declares, at every depth.
declare const names: readonly string[]
f.machine("idle", {
  idle: { load: f.to("ready", () => names), add: f.to("ready", () => [...names, "Ada"]) },
  ready: f.state<readonly string[]>()({}),
})
f.machine("idle", {
  // @ts-expect-error the state lets its readers change the list
  idle: { load: f.to("ready", () => names) },
  ready: f.state<string[]>()({}),
})
