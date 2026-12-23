import { child, nest } from "../src/compose.js"
import * as f from "../src/index.js"

// Machines that the compiled model shows and that their source only tells in part.
const common = { stop: "idle" } as const
export const goals = { finish: "done", first: "idle" } as const
const step = <T extends string>(to: T) => f.to(to)
const shared = { go: "b" } as const
const more = { late: { back: "idle" } } as const
const sub = f.machine("asking", { asking: { answer: "answered" }, answered: {} })

export const spread = f.machine("idle", {
  idle: { start: "busy", ...common },
  busy: {
    ...common,
    finish: goals.finish,
    skip: step("done"),
    count: f.stay(),
    save: f.task({ done: step("done"), fail: "idle" }),
  },
  done: {},
} as never)
export const constant = f.machine(goals.first, {
  idle: { start: "a", pick: "b" },
  a: shared,
  b: { ...shared, leave: "late" },
  ...more,
} as never)
export const nested = f.machine("idle", {
  idle: { start: "g" },
  g: nest("a", {
    a: { go: "b", out: "idle" },
    b: { ...common, kid: child(sub, { done: { answered: step("idle") } }) },
  })({ stop: "idle", all: goals.first }),
} as never)
