import type {
  Inferred,
  Valid,
  Start,
  Definition as Layout,
  Context,
  Resolve,
  Project,
} from "./author.js"
import type { Accepted, Args, Edge, Input, Model, Tagged, Variant } from "./model.js"
import { tagged } from "./model.js"
import { assemble, noOutputs, type Dispatch } from "./graph.js"
import {
  decision,
  shape,
  skip,
  type Body,
  type Check,
  type Decisions,
  type Destinations,
  type Outputs,
  type Reasons,
  type Result,
} from "./edge.js"
import {
  expand,
  type Branch,
  type SimpleRow,
  type CheckActivity,
  type Plan,
  type Replies,
  type Row,
  type Rows,
  type Select,
  type Table,
  type TaskStates,
} from "./activity.js"

type Tag<T> = T extends string ? T : T extends Tagged ? T["_tag"] : never
type Tags<K extends string> = K extends unknown ? { readonly _tag: K } : never
type Keys<T> = T extends unknown ? keyof T & string : never
type Exact<T, S extends Tagged, E extends Tagged, A> = {
  [F in keyof T]: F extends S["_tag"]
    ? {
        [J in keyof T[F]]: J extends E["_tag"]
          ? Check<S, NoInfer<T[F][J]>, F & string>
          : CheckActivity<S, F & string, J, NoInfer<T[F][J]>, A>
      }
    : never
}
type At<T, K, J> = K extends keyof T ? (J extends keyof T[K] ? T[K][J] : never) : never
export type RequiredEvents<Row> = {
  [K in keyof Row]-?: undefined extends Row[K] ? never : K
}[keyof Row] &
  string
type Denied<C> = [Reasons<Result<C>>] extends [never]
  ? never
  : { readonly _tag: "refused"; readonly reason: Reasons<Result<C>> }
type Kind<C> = C extends readonly (infer B)[] ? Kind<B> : C extends { to: null } ? "stay" : "enter"
type Taken<S extends Tagged, F extends string, C> = Accepted<
  Variant<S, Destinations<C, F>>,
  Outputs<Result<C>>
> & { readonly kind: Kind<C> }
export type Strict<S extends Tagged, F extends string, C> = Taken<S, F, C> | Denied<C>

type Follow<S extends Tagged, E extends Tagged, T, F extends string, C> =
  | Denied<C>
  | (Taken<S, F, C> & { readonly next: Next<S, E, T, Destinations<C, F>> })

type Method<
  S extends Tagged,
  E extends Tagged,
  T,
  F extends string,
  J extends string,
  Standard = (...args: Args<Variant<E, J>>) => Follow<S, E, T, F, At<T, F, J>>,
> = J extends `${F & TaskStates<T>}.done`
  ? Variant<E, J> extends { readonly value: infer V }
    ? <const Value extends V>(fields: {
        readonly value: Value
        readonly _tag?: never
      }) => Follow<S, E, T, F, Select<T[F & keyof T], F, { _tag: J; value: Value }, At<T, F, J>>>
    : Standard
  : Standard

/** A pure cursor. Each method computes one step, retaining its exact possible destinations. */
export type Next<S extends Tagged, E extends Tagged, T, F extends string> = {
  readonly [J in RequiredEvents<T[F & keyof T]> & E["_tag"]]: Method<S, E, T, F, J>
}

export interface Machine<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends string,
> extends Model<S, E, O, R> {
  readonly initial: Variant<S, Tag<I>>
  readonly next: Next<S, E, Rows<T>, Tag<I>>
  readonly internal: readonly (P & E["_tag"])[]
  readonly plans: readonly Plan[]
  /** Only events handled by every possible source are accepted. Use attempt for dynamic dispatch. */
  readonly step: <
    const F extends Input<S>,
    const J extends Input<Variant<E, RequiredEvents<Rows<T>[NoInfer<Tag<F>> & keyof Rows<T>]>>>,
  >(
    state: F,
    event: J,
  ) => Strict<S, Tag<F>, Select<T[Tag<F> & keyof T], Tag<F>, J, At<Rows<T>, Tag<F>, Tag<J>>>>
  readonly can: (state: Input<S>, event: Input<E>) => boolean
}

type Spec = { state: Tagged; event: Tagged; output?: Tagged; reason?: unknown; tasks?: object }
type Out<A extends Spec> = A extends { output: infer O extends Tagged } ? O : Tagged
type Reason<A extends Spec> = A extends { reason: infer R } ? R : unknown
type Tasks<A> = A extends { tasks: infer T } ? T : {}
type Define<A extends Spec, S extends Tagged = A["state"], E extends Tagged = A["event"]> = <
  const T extends Table<S, E, Out<A>, Reason<A>, Tasks<A>>,
  const I extends Input<S>,
  const P extends Keys<T[keyof T]> & E["_tag"] = never,
>(definition: {
  readonly initial: I
  readonly states: T &
    Exact<T, S, E, Tasks<A>> &
    Record<Exclude<keyof Tasks<A>, S["_tag"]> | Extract<E["_tag"], Replies<T, Tasks<A>>["_tag"]>, never>
  readonly internal?: readonly P[]
}) => Machine<
  S,
  E | Replies<T, Tasks<A>>,
  A extends { output: infer O extends Tagged } ? O : Outputs<Decisions<Rows<T>>>,
  A extends { reason: infer R } ? R : Reasons<Decisions<Rows<T>>>,
  T,
  I,
  P | Replies<T, Tasks<A>>["_tag"]
>

type Simple = Readonly<Record<string, SimpleRow<string>>>
/** Infer the protocol from each row. A row callback can reuse the direct rows' event inputs. */
export function machine<const T extends Layout, const A, const I extends Start<Resolve<T, A>>>(
  initial: I,
  states: T & Context<A> & Valid<NoInfer<Resolve<T, A>>>,
): Inferred<{ [K in keyof T]: Resolve<T, A>[K] }, I>
export function machine<
  const T extends Simple,
  const I extends keyof T & string,
  const P extends Keys<T[keyof T]> = never,
>(definition: {
  readonly initial: I
  readonly states: T & { [K in keyof T]: SimpleRow<keyof T & string> } & Record<
      Extract<Keys<T[keyof T]>, Replies<T, {}>["_tag"]>,
      never
    >
  readonly internal?: readonly P[]
}): Machine<
  Tags<keyof T & string>,
  Tags<Keys<T[keyof T]>> | Replies<T, {}>,
  never,
  never,
  T,
  I,
  P | Replies<T, {}>["_tag"]
>
/** Bring existing tagged unions. The table still determines each edge and its result. */
export function machine<A extends Spec>(): Define<A>
export function machine(definition?: unknown, states?: Layout): unknown {
  if (definition === undefined) return build
  return build((states ? { initial: definition, states } : definition) as Definition)
}

type Definition = {
  initial: Tagged | string
  states: Record<string, Row | ((bind: typeof on) => Row)>
  internal?: readonly string[]
}

function on(define: (events: Row) => Row, events: Row) {
  return define(events)
}

function build({ initial, states: definitions, internal = [] }: Definition) {
  const plans: Plan[] = []
  const replies: string[] = []
  const start = tagged<Tagged>(initial)
  if (!Object.hasOwn(definitions, start._tag))
    throw new TypeError(`Unknown initial state "${start._tag}"`)
  const states = new Map<string, Row>()
  const events = new Map<string, Project | undefined>()
  for (const [from, entry] of Object.entries(definitions)) {
    const row = typeof entry === "function" && !(shape in entry) ? entry(on) : entry
    if (!row || typeof row !== "object" || Array.isArray(row))
      throw new TypeError(`Expected an event table for "${from}"`)
    states.set(from, row)
  }
  const edges: Edge<Tagged, Tagged>[] = []
  const rows = new Map<string, Map<string, Dispatch>>()
  for (const [from, row] of states) {
    const shared = typeof definitions[from] === "function"
    const routes = new Map<string, Dispatch>()
    rows.set(from, routes)
    const entries = Object.entries(row)
    for (const [event] of entries) if (!events.has(event)) events.set(event, undefined)
    expand(from, { states, plans, entries, replies })
    for (const [event, value] of entries) {
      const branches: readonly Branch[] = Array.isArray(value) ? value : [value]
      if (!branches.length) throw new TypeError(`No targets for ${from}.${event}`)
      const targets = new Set<string | null>()
      const location = from + "." + event
      const compiled = Array.from(branches, (branch, index): Target => {
        const bare = typeof branch === "string"
        const destination = bare ? branch : branch?.to
        const to = destination === null ? from : destination
        const kind = destination === null ? "stay" : "enter"
        if (typeof to !== "string" || !states.has(to))
          throw new TypeError(`Unknown target "${to}" at ${location}`)
        if (!targets.has(destination)) edges.push(Object.freeze({ from, event, to, kind }))
        targets.add(destination)
        if (bare) {
          if (index + 1 !== branches.length) throw new TypeError(`Unreachable fallback at ${location}`)
          const project = states.get(to)![shape]
          if (project && !shared) events.set(event, project)
          return { to, kind, map: (_, e) => project?.(e) ?? {} }
        }
        const map = branch.map
        if (typeof map !== "function") throw new TypeError(`Expected a mapper at ${location}`)
        // Row callbacks inherit field projection from direct edges, even ones declared later.
        return {
          to,
          kind,
          map: shared
            ? (s, e) => (map as (state: Tagged, input: object) => Body)(s, events.get(event)?.(e) ?? e)
            : map,
        }
      })
      routes.set(event, choose(compiled, location))
    }
  }
  for (const name of replies)
    if (events.has(name)) throw new TypeError(`Event "${name}" conflicts with a state outcome`)
  for (const name of internal)
    if (!events.has(name)) throw new TypeError(`Unknown internal event "${name}"`)

  return assemble(rows, { initial: start, internal: [...internal, ...replies], edges, plans })
}

type Target = { to: string; kind: "enter" | "stay"; map: Exclude<Branch, string>["map"] }
function choose(branches: readonly Target[], location: string): Dispatch {
  return (state, event) => {
    for (const route of branches) {
      const body = route.map(state, event)
      if (body === skip) continue
      if (!body || typeof body !== "object" || body instanceof Promise)
        throw new TypeError(`Invalid decision at ${location}`)
      if (body[decision] === "refused") return { _tag: "refused", reason: body.reason }
      const result = body[decision] === "emit" ? body : undefined
      return {
        _tag: "accepted",
        kind: route.kind,
        state: { ...(result ? result.data : body), _tag: route.to },
        outputs: result?.outputs ?? noOutputs,
      }
    }
    throw new TypeError(`Every edge skipped at ${location}`)
  }
}
