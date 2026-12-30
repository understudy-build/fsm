import { child, type ChildRef, history, join, nest } from "../src/compose.js"
import {
  after,
  machine,
  on,
  data,
  discard,
  task,
  to,
  type Actor,
  type ActorRef,
  type Machine,
  type Model,
  type Readable,
} from "../src/index.js"
import type { Tree } from "../src/persist.js"
import { emit, when } from "../src/workflow.js"

// Explicit contracts reject child and join completions that omit required destination fields.
const subDone = machine("open", { open: { finish: "done" }, done: {} })
type PaidState = { idle: void; paid: { amount: number } }
machine<{ state: PaidState; event: { go: void } }>()({
  initial: "idle",
  states: {
    // @ts-expect-error paid requires amount
    idle: { pay: child(subDone, { done: "paid" }) },
    paid: {},
  },
})
machine<{ state: PaidState; event: { go: void } }>()({
  initial: "idle",
  states: {
    // @ts-expect-error paid requires amount
    idle: { both: join({ a: [subDone, "done"] }, "paid") },
    paid: {},
  },
})

// Excess fields on one member of a union mapper result are rejected.
declare const flag: boolean
machine<{ state: { a: void; b: { x: number } }; event: { go: void } }>()({
  initial: "a",
  states: {
    a: {
      // @ts-expect-error extra field on one union member
      go: to("b", () => (flag ? { x: 1, extra: 2 } : { x: 1 })),
    },
    b: {},
  },
})
machine<{ state: { a: void; b: { x: number } }; event: { go: void }; output: { type: "ping" } }>()({
  initial: "a",
  states: {
    a: {
      // @ts-expect-error extra field on one union member of an emitted payload
      go: to("b", () => emit(flag ? { x: 1, extra: 2 } : { x: 1 }, { type: "ping" })),
    },
    b: {},
  },
})

// Union destinations in to() validate the mapper result against every possible target.
const target: "a" | "b" = flag ? "a" : "b"
machine("x", {
  x: { go: to(target, () => {}) },
  a: {},
  b: {},
})
machine("x", {
  x: {
    // @ts-expect-error b requires amount
    go: to(target, () => {}),
  },
  a: {},
  b: data<{ amount: number }>,
})

// Indexed hierarchical tables preserve group memberships and nested transitions.
const indexedSub = nest("a", { a: { go: "b" }, b: {} })()
const indexedRows: Record<string, typeof indexedSub> = { start: indexedSub }
const indexedChart = machine("start", indexedRows)
indexedChart.groups.start?.matches(indexedChart.initial)
indexedChart.next.go()

// Step and cursor results keep union destinations inside one Accepted record.
const branchy = machine("x", { x: { go: "a", back: "b" }, a: {}, b: {} })
const stepped = branchy.step("x", flag ? "go" : "back")
const steppedCopy: typeof stepped = { ...stepped }
const unionDest = machine("x", { x: { go: to(target, () => {}) }, a: {}, b: {} })
const cursorStep = unionDest.next.go()
const cursorCopy: typeof cursorStep = { ...cursorStep }
void [steppedCopy, cursorCopy]

// Exported cursors, explicit-contract child machines, joins, tasks and history emit portable declarations.
type ExplicitS = { idle: void; active: void; done: void }
type ExplicitE = { go: void }
const approveBare = machine("asking", {
  asking: { approve: "approved", deny: "denied" },
  approved: {},
  denied: {},
})
const approveData = machine("asking", {
  asking: { approve: "approved", deny: "denied" },
  approved: data<{ amount: number }>,
  denied: {},
})
export const explicitBareChild = machine<{ state: ExplicitS; event: ExplicitE }>()({
  initial: "idle",
  states: {
    idle: { go: "active" },
    active: { check: child(approveBare, { done: { approved: "done", denied: "idle" } }) },
    done: {},
  },
})
export const explicitDataChild = machine<{ state: ExplicitS; event: ExplicitE }>()({
  initial: "idle",
  states: {
    idle: { go: "active" },
    active: { check: child(approveData, { done: { approved: "done", denied: "idle" } }) },
    done: discard,
  },
})
export const explicitTask = machine<{ state: ExplicitS; event: ExplicitE }>()({
  initial: "idle",
  states: {
    idle: { go: "active" },
    active: { load: task(data<number>, { done: "done", fail: "idle" }) },
    done: discard,
  },
})
export const explicitAuto = machine<{ state: ExplicitS; event: ExplicitE }>()({
  initial: "idle",
  states: {
    idle: { go: "active" },
    active: { wait: after(10, "done"), auto: when(() => true, "done") },
    done: {},
  },
})
const loop = machine("x", { x: { go: "a" }, a: { back: "x" } })
export const exportedNext = loop.next.go().next
export const exportedStep = loop.next.go()
const keyed = machine("idle", {
  idle: { start: "running" },
  running: on(data<{ id: number }>, { stop: "idle" }),
})
export const exportedDataStep = keyed.next.start({ id: 1 })
export const exportedJoin = machine("idle", {
  idle: { go: "running" },
  running: { both: join({ a: [approveData, "approved"] }, "done") },
  done: {},
})
const nestedGroup = nest("draft", {
  draft: on(data<{ text: string }>, { finish: "done" }),
  done: {},
})({ close: "closed" })
export const exportedHistory = machine("closed", {
  closed: { resume: history("open") },
  open: nestedGroup,
})
export const exportedHistoryStep = exportedHistory.next.resume({ text: "hi" })
const taskCursorModel = machine("idle", {
  idle: { start: "busy" },
  busy: { run: task(data<number>, { done: to("done", (_, value) => ({ value })), fail: "idle" }) },
  done: data<{ value: number }>,
})
export const exportedTaskStep = taskCursorModel.next.start()

// Public interfaces preserve widening and narrowing assignability.
type VarSA = { readonly state: "a" }
type VarSB = { readonly state: "b" }
type VarSAB = VarSA | VarSB
type VarEA = { readonly type: "go" }
type VarEB = { readonly type: "stop" }
type VarEAB = VarEA | VarEB
type VarOA = { readonly type: "outA" }
type VarOB = { readonly type: "outB" }
declare const varRead: Readable<VarSA>
const _varRead: Readable<VarSAB> = varRead
declare const varRef: ActorRef<VarSA, VarEAB, {}, VarOA, "r1">
const _varRefS: ActorRef<VarSAB, VarEAB, {}, VarOA, "r1"> = varRef
const _varRefE: ActorRef<VarSA, VarEA, {}, VarOA, "r1"> = varRef
const _varRefOR: ActorRef<VarSA, VarEAB, {}, VarOA | VarOB, "r1" | "r2"> = varRef
// Fewer events force a comparison of the members, which must still accept any wider output.
const _varRefAny: ActorRef<VarSAB, VarEA, {}, unknown, unknown> = varRef
declare const varRefSmall: ActorRef<VarSA, VarEA, {}, VarOA | VarOB, "r1">
// @ts-expect-error an actor cannot gain an event
const _varRefMoreE: ActorRef<VarSA, VarEAB, {}, VarOA | VarOB, "r1"> = varRefSmall
// @ts-expect-error an actor cannot lose an output
const _varRefLessO: ActorRef<VarSA, VarEA, {}, VarOA, "r1"> = varRefSmall
declare const varChild: ChildRef<VarSA, VarEAB, {}, VarOA, "r1">
const _varChildS: ChildRef<VarSAB, VarEAB, {}, VarOA, "r1"> = varChild
const _varChildE: ChildRef<VarSA, VarEA, {}, VarOA, "r1"> = varChild
declare const varActor: Actor<VarSA, VarEAB, {}, VarOA, "r1">
const _varActorE: Actor<VarSA, VarEA, {}, VarOA, "r1"> = varActor
declare const varMachine: Machine<VarSAB, VarEAB, VarOA, "r1", { a: {}; b: {} }, "a", "go">
const _varMachineI: Machine<VarSAB, VarEAB, VarOA, "r1", { a: {}; b: {} }, "a" | "b", "go"> =
  varMachine
const _varMachineP: Machine<VarSAB, VarEAB, VarOA, "r1", { a: {}; b: {} }, "a", "go" | "stop"> =
  varMachine
declare const varMachineSmall: Machine<VarSA, VarEA, never, never, { a: {} }, "a", never>
const _varMachineT: Machine<VarSA, VarEA, never, never, { a: {}; b: {} }, "a", never> =
  varMachineSmall
declare const varModel: Model<VarSA, VarEA, VarOA, "r1">
const _varModel: Model<VarSA, VarEA, VarOA | VarOB, "r1" | "r2"> = varModel
declare const varTree: Tree<typeof varMachineSmall>
const _varTree: Tree<typeof _varMachineT> = varTree
void [
  _varRead,
  _varRefS,
  _varRefE,
  _varRefOR,
  _varRefAny,
  _varRefMoreE,
  _varRefLessO,
  _varChildS,
  _varChildE,
  _varActorE,
  _varMachineI,
  _varMachineP,
  _varMachineT,
  _varModel,
  _varTree,
]

// A completion must be declared in every variant of a child configuration.
declare const optionalDone: { done?: { done: "loaded" } }
declare const dynamicDone: { when: () => boolean } | { done: { done: "loaded" } }
// @ts-expect-error a reply cannot be checked against an optional done map
child(subDone, optionalDone)
// @ts-expect-error disjoint options cannot hide a private reply
child(subDone, dynamicDone)
// @ts-expect-error keyed children also require a fixed set of exits
child(subDone).each(() => ["a"], optionalDone)
