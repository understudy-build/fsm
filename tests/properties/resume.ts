import * as fc from "fast-check"
import { z } from "zod"

import { deadline, debounce } from "../../src/activities.js"
import { child, group, parallel } from "../../src/compose.js"
import * as f from "../../src/index.js"
import { when } from "../../src/workflow.js"

// Machines whose saves hold every kind of work that a restart can continue: tasks, four kinds of
// timer, a group, children, regions and nested regions.

const states = ["a", "b", "c", "z"] as const
type State = (typeof states)[number]
type Working = Exclude<State, "z">
type Edge = { to: State | "stay"; add: number }
type Work = { name: string } & (
  | { kind: "after"; ms: number; next: Edge }
  /** It starts again when the number changes. */
  | { kind: "keyed"; ms: number; next: Edge }
  | { kind: "deadline"; at: number; next: Edge }
  | { kind: "debounce"; ms: number; next: Edge }
  | { kind: "task"; input: boolean; done: Edge }
)
/** `rule` is where a new release sends whoever is in this state. */
type Row = { on: Record<string, Edge | null>; work: readonly Work[]; rule: Edge | null }
/** One machine. `a` shares the work of a group with its `mate`. */
type Part = { mate: "b" | "c"; common: readonly Work[]; rows: Record<Working, Row> }
type Page = {
  shape: "children" | "regions" | "nested"
  left: Part
  right: Part
  limit: { ms: number; to: "rest" | "stay" } | null
  skip: boolean
}
export type Spec = { shape: "flat"; part: Part } | Page

export const events = ["go", "turn", "bump"]

function edge(targets: readonly State[]): fc.Arbitrary<Edge> {
  const to = fc.oneof(
    { weight: 2, arbitrary: fc.constant("stay" as const) },
    { weight: 3, arbitrary: fc.constantFrom(...targets) },
  )
  return fc.record({ to, add: fc.nat(1) })
}

/**
 * With a debounce there are no rules. The actor that never stops looks at new rules only on an
 * event, which would restart the debounce.
 */
type Options = { debounced: boolean }

/** An integer among the names comes first in an object, wherever the machine declares it. */
function works([first, second]: readonly [string, string], { debounced }: Options) {
  const kind = <K extends string>(name: K) => fc.constant(name)
  const ms = fc.constantFrom(3, 5, 5, 8)
  const next = edge(states)
  // Whatever can be due at once stays or ends in the last state, so that no two states take turns
  // forever.
  const last = edge(["z"])
  const work = fc.oneof(
    fc.record({ kind: kind("task"), input: fc.boolean(), done: next }),
    fc.record({ kind: kind("after"), ms: fc.constantFrom(0, 0, 3, 5, 5, 8), next: last }),
    fc.record({ kind: kind("keyed"), ms, next }),
    fc.record({ kind: kind("deadline"), at: fc.constantFrom(0, 2, 5, 12), next: last }),
    ...(debounced
      ? [{ weight: 3, arbitrary: fc.record({ kind: kind("debounce"), ms, next }) }]
      : []),
  )
  return fc
    .array(work, { maxLength: 2 })
    .map((list) => list.map((found, index): Work => ({ name: index ? second : first, ...found })))
}

function parts({ debounced }: Options): fc.Arbitrary<Part> {
  const on = fc.record(
    Object.fromEntries(events.map((event) => [event, fc.option(edge(states), { freq: 3 })])),
  )
  const row = (names: readonly [string, string], later: readonly State[]) =>
    fc.record({
      on,
      work: works(names, { debounced }),
      rule: debounced
        ? fc.constant(null)
        : fc.option(fc.record({ to: fc.constantFrom(...later), add: fc.nat(1) }), { freq: 2 }),
    })
  return fc.record({
    mate: fc.constantFrom("b", "c"),
    common: works(["7", "x"], { debounced }),
    // Rules only go forward, so that they come to an end.
    rows: fc.record({
      a: row(["y", "3"], ["b", "c", "z"]),
      b: row(["w", "1"], ["c", "z"]),
      c: row(["5", "v"], ["z"]),
    }),
  })
}

export function specs({ debounced }: Options): fc.Arbitrary<Spec> {
  const part = parts({ debounced })
  return fc.oneof(
    { withCrossShrink: true },
    { weight: 1, arbitrary: fc.record({ shape: fc.constant("flat"), part }) },
    {
      weight: 3,
      arbitrary: fc.record({
        shape: fc.constantFrom("children", "regions", "nested"),
        left: part,
        right: part,
        limit: fc.option(
          fc.record({ ms: fc.constantFrom(4, 9), to: fc.constantFrom("rest", "stay") }),
          { freq: 2 },
        ),
        skip: debounced ? fc.constant(false) : fc.constantFrom(false, false, true),
      }),
    },
  )
}

type Data = { readonly n: number }
const Count = f.schema(z.strictObject({ n: z.number() }))
/** The rules hold only while this is on, as when a new release brings them. */
export type Release = { on: boolean }

function machine({ mate, common, rows }: Part, release: Release) {
  function follow({ to, add }: Edge) {
    const map = ({ n }: Data) => ({ n: n + add })
    return to === "stay" ? f.stay(map as never) : f.to(to as never, map as never)
  }
  function start(work: Work): unknown {
    switch (work.kind) {
      case "after":
        return f.after(work.ms, follow(work.next) as never)
      case "keyed":
        return f.after(work.ms, { key: ({ n }: Data) => n, next: follow(work.next) } as never)
      case "deadline":
        return deadline(() => work.at, follow(work.next) as never)
      case "debounce":
        return debounce(work.ms, follow(work.next) as never)
      case "task":
        return f.task({
          ...(work.input && { input: "n" }),
          done: follow(work.done),
          fail: "z",
        } as never)
    }
  }
  const cells = (list: readonly Work[]) =>
    Object.fromEntries(list.map((work) => [work.name, start(work)]))
  const tick = f.stay(({ n }: Data) => ({ n }))
  function state(name: Working) {
    const { on, work, rule } = rows[name]
    return f.on(Count, {
      tick,
      ...cells(work),
      ...Object.fromEntries(
        Object.entries(on).flatMap(([event, found]) => (found ? [[event, follow(found)]] : [])),
      ),
      ...(rule && { ["rule-" + name]: when(() => release.on, follow(rule) as never) }),
    } as never)
  }
  const alone = mate === "b" ? "c" : "b"
  return f.machine(
    { state: "a", data: { n: 0 } } as never,
    {
      pair: group({ a: state("a"), [mate]: state(mate) } as never, cells(common) as never),
      [alone]: state(alone),
      z: f.on(Count, { tick, go: f.to("a") } as never),
    } as never,
  )
}

export type Model = f.Machine<f.Snapshot, f.Event, unknown, unknown, {}, unknown, never>
export function build(spec: Spec, release: Release): Model {
  function page({ shape, left, right, limit, skip }: Page) {
    const members = { left: machine(left, release), right: machine(right, release) }
    const row = {
      ...(limit && { limit: f.after(limit.ms, limit.to === "rest" ? "rest" : f.stay()) }),
      ...(skip && { skip: when(() => release.on, "rest" as never) }),
    }
    const both =
      shape === "children"
        ? {
            ...row,
            tick: f.stay(),
            left: child(members.left as never),
            right: child(members.right as never),
          }
        : (parallel(members as never) as unknown as (row: object) => object)(row)
    const model = f.machine("page", {
      page: both,
      rest: { tick: f.stay(), back: "page" },
    } as never)
    return shape === "nested"
      ? f.machine("top", { top: parallel({ inner: model } as never) } as never)
      : model
  }
  return (spec.shape === "flat" ? machine(spec.part, release) : page(spec)) as unknown as Model
}

/** The services of an actor. Each one is what `hear` returns for the path of its task. */
export function services(spec: Spec, hear: (path: string) => unknown): object {
  function own({ common, rows }: Part, path: string) {
    const tasks = [common, ...Object.values(rows).map(({ work }) => work)]
      .flat()
      .filter(({ kind }) => kind === "task")
    return tasks.length
      ? { tasks: Object.fromEntries(tasks.map(({ name }) => [name, hear(path + name)])) }
      : {}
  }
  if (spec.shape === "flat") return own(spec.part, "")
  const { shape, left, right } = spec
  const path = shape === "nested" ? "inner." : ""
  const children = { left: own(left, path + "left."), right: own(right, path + "right.") }
  return { children: shape === "nested" ? { inner: { children } } : children }
}
