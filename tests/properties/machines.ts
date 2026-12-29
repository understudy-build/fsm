import * as fc from "fast-check"

import * as f from "../../src/index.js"

// A random machine and an interpreter for its description, written without the library. Whatever a
// machine does has to agree with the interpreter.

type Data = { n: number }
export type Names = { states: readonly string[]; events: readonly string[] }
/** Every rule adds to a counter that wraps at 5, so that the reachable states are finite. */
export type Rule =
  | { kind: "enter"; target: string; add: number }
  | { kind: "stay"; add: number }
  | { kind: "refuse above"; limit: number; add: number }
  | { kind: "enter if even"; target: string; add: number; otherwise: number }
export type Spec = { initial: string; rows: Record<string, Record<string, Rule>> }
export type Place = { state: string; data: Data }
export type Outcome = { status: "accepted" | "ignored" } | { status: "refused"; reason: string }

export const wrap = (n: number) => ({ n: n % 5 })

export function rule(states: Names["states"]): fc.Arbitrary<Rule> {
  const target = fc.constantFrom(...states)
  const add = fc.integer({ min: 0, max: 4 })
  const kind = <K extends string>(name: K) => fc.constant(name)
  return fc.oneof(
    fc.record({ kind: kind("enter"), target, add }),
    fc.record({ kind: kind("stay"), add }),
    fc.record({ kind: kind("refuse above"), limit: add, add }),
    fc.record({ kind: kind("enter if even"), target, add, otherwise: add }),
  )
}

export function specs(names: Names): fc.Arbitrary<Spec> {
  const row = fc.record(
    Object.fromEntries(names.events.map((event) => [event, rule(names.states)])),
    {
      requiredKeys: [],
    },
  )
  return fc.record({
    initial: fc.constantFrom(...names.states),
    rows: fc.record(Object.fromEntries(names.states.map((state) => [state, row]))),
  }) as fc.Arbitrary<Spec>
}

/** What the description says about one event. */
export function expected(spec: Spec, place: Place, event: string): [Outcome, Place] {
  const found = spec.rows[place.state]![event]
  return found ? follow(found, place) : [{ status: "ignored" }, place]
}

/** What a rule does, given the value that a reply carries. */
export function follow(found: Rule, place: Place, value = 0): [Outcome, Place] {
  const { n } = place.data
  const add = (amount: number) => wrap(n + amount + value)
  const accept = (state: string, data: Data): [Outcome, Place] => [
    { status: "accepted" },
    { state, data },
  ]
  switch (found.kind) {
    case "enter":
      return accept(found.target, add(found.add))
    case "stay":
      return accept(place.state, add(found.add))
    case "refuse above":
      return n > found.limit
        ? [{ status: "refused", reason: "full" }, place]
        : accept(place.state, add(found.add))
    case "enter if even":
      return n % 2 === 0
        ? accept(found.target, add(found.add))
        : accept(place.state, add(found.otherwise))
  }
}

/** The same rule for the library. `read` finds the number in a reply. */
export function compile(found: Rule, read: (reply: never) => number = () => 0) {
  const add =
    (amount: number) =>
    ({ n }: Data, reply?: unknown) =>
      wrap(n + amount + read(reply as never))
  switch (found.kind) {
    case "enter":
      return f.to(found.target, add(found.add))
    case "stay":
      return f.stay(add(found.add))
    case "refuse above":
      return f.stay((data: Data, reply?: unknown) =>
        data.n > found.limit ? f.refuse("full") : add(found.add)(data, reply),
      )
    case "enter if even":
      return [
        f.to(found.target, (data: Data, reply?: unknown) =>
          data.n % 2 ? f.skip : add(found.add)(data, reply),
        ),
        f.stay(add(found.otherwise)),
      ]
  }
}

type Any = f.Machine<Place, { type: string }, never, string, {}, Place, never>
/** Build the machine through the public API. Its names only exist at run time. */
export function build({ initial, rows }: Spec): Any {
  const table = Object.entries(rows).map(([state, row]) => [
    state,
    f.on(
      f.data<Data>,
      Object.fromEntries(Object.entries(row).map(([event, found]) => [event, compile(found)])),
    ),
  ])
  return f.machine(
    { state: initial, data: { n: 0 } } as never,
    Object.fromEntries(table) as never,
  ) as unknown as Any
}

export const start = ({ initial }: Spec): Place => ({ state: initial, data: { n: 0 } })
