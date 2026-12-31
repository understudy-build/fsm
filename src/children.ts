import {
  type Keys,
  type KindOf,
  type Kinds,
  type Names,
  type ServiceKinds,
  type Outcome,
  type ChildPlan,
  type Context,
  reply,
  home,
} from "./activity.js"
import type { Key } from "./actor.js"
import type { Item } from "./batch.js"
import type { LoanOptions, Loans } from "./borrow.js"
import type { Child, ChildOf } from "./child.js"
import type { Delivery } from "./edge.js"
import { choices } from "./graph.js"
import type { Join } from "./join.js"
import type { Machine } from "./machine.js"
import {
  type Variant,
  type StateOf,
  type Snapshot,
  type IsNever,
  type Input,
  type Event,
  invalid,
} from "./model.js"
import { mount } from "./mount.js"
import type { Node } from "./nodes.js"
import type { Parallel } from "./parallel.js"
import { perKey } from "./schedule.js"
import type { RuntimeModel } from "./transition.js"
import type {
  TaskOptions,
  WatchOptions,
  RequiredTasks,
  RequiredWatches,
  CheckOptions,
  OptionKeys,
} from "./work.js"

export type Members = Record<string, readonly [unknown, string]>
type ExitData<M, L extends string> = Variant<StateOf<M>, L>["data"]
/** What a child leaves behind: the data of its exit state, with its key when it has one. */
export type Exit<M, L extends string, KBox = never> = [KBox] extends [never]
  ? ExitData<M, L>
  : KBox extends readonly [infer K]
    ? Item<K, ExitData<M, L>>
    : never
export type Results<P extends Members> = {
  readonly [N in keyof P]: ExitData<P[N][0], P[N][1]>
}
type Joined<Row> = {
  [N in Keys<Row, "join">]: Row[N] extends Join<Members, infer D>
    ? { event: `${N}.done`; target: D }
    : never
}[Keys<Row, "join">]
export type Completions<Row> = [KindOf<Row> & ("child" | "join")] extends [never]
  ? never
  : | Joined<Row>
    | {
        [N in Keys<Row, "child">]: Row[N] extends { readonly done: infer D }
          ? {
              [L in keyof D & string]: { event: `${N}.done.${L}`; target: D[L] }
            }[keyof D & string]
          : never
      }[Keys<Row, "child">]
export type DeclarationOf<T, N, Kind = Child> = {
  [F in keyof T]: N extends keyof T[F] ? Extract<T[F][N], Kind> : never
}[keyof T]
type RowJoins<Row, Except> =
  "join" extends KindOf<Row>
    ? {
        [K in Exclude<keyof Row & string, Except>]: Row[K] extends Join<infer P, infer _D>
          ? P
          : never
      }[Exclude<keyof Row & string, Except>]
    : never
type RowRegions<Row> =
  "parallel" extends KindOf<Row>
    ? Row extends { readonly "(regions)": Parallel<infer P> }
      ? P
      : never
    : never
type Regions<T> = { [F in keyof T]: RowRegions<T[F]> }[keyof T]
export type RegionNames<T> = JoinedNames<Regions<T>>
type Joins<T, Except = never> = { [F in keyof T]: RowJoins<T[F], Except> }[keyof T]
type JoinedNames<P> = P extends unknown ? keyof P & string : never
/** The children that have a state of their own. The state of a region is data of its machine. */
export type RowTreeNames<Row> = [KindOf<Row> & ("child" | "join")] extends [never]
  ? never
  : Keys<Row, "child"> | JoinedNames<RowJoins<Row, never>>
export type TreeNames<T> = [Kinds<T> & ("child" | "join")] extends [never]
  ? never
  : Names<T, "child"> | JoinedNames<Joins<T>>
/** Every name under `children`: those children, and the regions. */
export type RowChildNames<Row> = [KindOf<Row> & ("child" | "join" | "parallel")] extends [never]
  ? never
  : Keys<Row, "child"> | JoinedNames<RowJoins<Row, never> | RowRegions<Row>>
export type RawChildNames<T, Except = never> =
  | Names<T, "child">
  | JoinedNames<Joins<T, Except> | Regions<T>>
export type ChildNames<T, Except = never> = [Kinds<T> & ("child" | "join" | "parallel")] extends [
  never,
]
  ? never
  : RawChildNames<T, Except>
type JoinedModel<P, N> = P extends Members ? (N extends keyof P ? P[N][0] : never) : never
export type Member<T, N> = DeclarationOf<T, N>["model"] | JoinedModel<Joins<T> | Regions<T>, N>
export type ChildKeyed<T, N> =
  DeclarationOf<T, N> extends infer D
    ? [D] extends [never]
      ? false
      : D extends Child<unknown, unknown, never, infer KBox, boolean>
        ? [KBox] extends [never]
          ? false
          : true
        : false
    : false
export type ChildKey<T, N> =
  DeclarationOf<T, N> extends infer D
    ? [D] extends [never]
      ? never
      : D extends Child<unknown, unknown, never, infer KBox, boolean>
        ? [KBox] extends [never]
          ? never
          : KBox extends readonly [infer K]
            ? K
            : never
        : never
    : never
export type ChildConditional<T, N> =
  DeclarationOf<T, N> extends infer D
    ? [D] extends [never]
      ? true
      : D extends Child<unknown, unknown, never, unknown, infer Cond>
        ? Cond
        : false
    : false
export type ChildHandle<T, N> =
  ChildKeyed<T, N> extends true
    ? ReadonlyMap<ChildKey<T, N>, ChildOf<Member<T, N>>>
    : ChildOf<Member<T, N>>
export type Children<T> = {
  readonly [N in ChildNames<T>]?: ChildHandle<T, N>
}
export type RowsOf<M> =
  M extends Machine<infer _S, infer _E, infer _O, infer _R, infer T, infer _I, infer _P> ? T : never

// Never marks a region: its outputs, failures and first state are those of the whole machine.
type ChildSource<T, N, S extends Snapshot> =
  N extends RegionNames<T>
    ? never
    : ChildKeyed<T, N> extends true
      ? ChildKey<T, N>
      : Variant<
          S,
          { [F in keyof T & string]: N extends RowChildNames<T[F]> ? F : never }[keyof T & string]
        >["data"]

type ChildSettings<M, Source> =
  M extends Machine<infer CS, infer CE, infer CO, infer _CR, infer CT, infer _CI, infer _CP>
    ? ServiceKinds<CT> extends infer K extends string
      ? ([K] extends [never]
          ? { readonly tasks?: never; readonly watch?: never; readonly children?: never }
          : ("task" extends K ? TaskOptions<CS, CE, CT> : { readonly tasks?: never }) &
              ("watch" extends K ? WatchOptions<CS, CT> : { readonly watch?: never }) &
              ([Extract<K, "child" | "join" | "parallel">] extends [never]
                ? { readonly children?: never }
                : Bindings<CT, CS, RawChildNames<CT>>)) &
          LoanOptions<CT> &
          ([Source] extends [never]
            ? { readonly onOutput?: never; readonly initial?: never; readonly onError?: never }
            : (IsNever<M, CO> extends true
                ? { readonly onOutput?: never }
                : { readonly onOutput: Delivery<CO> }) & {
                readonly initial?: Input<CS> | ((source: Source) => Input<CS>)
                readonly onError?: (cause: unknown) => void
              })
      : never
    : never

type HasRequiredServices<M, Region> =
  M extends Machine<infer _CS, infer _CE, infer CO, infer _CR, infer CT, infer _CI, infer _CP>
    ? None<NeededNames<CT, Region extends true ? never : CO>> extends true
      ? false
      : true
    : false
export type None<K> = [K] extends [never] ? true : false
type RequiredChildNames<T, CN extends string = ChildNames<T>> = [CN] extends [never]
  ? never
  : {
      [N in CN]: HasRequiredServices<
        Member<T, N>,
        N extends RegionNames<T> ? true : false
      > extends true
        ? N
        : never
    }[CN]
// An alias of its own spares machines without children the lookup.
type ChildrenName<T> =
  None<RequiredChildNames<T, RawChildNames<T>>> extends true ? never : "children"
type ServiceNames<T> = {
  task: None<RequiredTasks<T>> extends true ? never : "tasks"
  watch: None<RequiredWatches<T>> extends true ? never : "watch"
  child: ChildrenName<T>
  join: ChildrenName<T>
  parallel: ChildrenName<T>
}
/** The options a machine cannot start without. */
type NeededNames<T, O> =
  | ServiceNames<T>[ServiceKinds<T>]
  | (None<Loans<T>> extends true ? never : "resources")
  | (IsNever<T, O> extends true ? never : "onOutput")
/**
 * The options parameter for an argument C, which is never until it is inferred. When C lacks a
 * needed option, the parameter shrinks to the needed ones, so the error prints those alone. Valid
 * options in C stay allowed there, or the error would blame them instead.
 */
export type Checked<
  C,
  S extends Snapshot,
  T,
  O,
  Opts,
  Extra extends string,
  Needed extends PropertyKey = NeededNames<T, O>,
> = [Needed] extends [keyof C]
  ? [C] extends [never]
    ? Opts
    : C & NoInfer<CheckOptions<C, S, T, Extra, Opts>>
  : { readonly [K in Needed]: Opts[K & keyof Opts] } & Given<keyof C & (OptionKeys | Extra)>
type Given<K extends PropertyKey> = [K] extends [never] ? unknown : { readonly [N in K]: unknown }
// T is unknown for a machine typed as any, and at first for one made in the call by a helper with an
// overload that returns a function.
type NeedsOptions<T, O> = unknown extends T
  ? false
  : None<NeededNames<T, O>> extends true
    ? false
    : true
/**
 * Check the empty argument list against the required options so the error names
 * the missing services. Calls with options use the other overload alone.
 */
export type Omitted<A, T, O, Opts> = [A] extends [readonly []]
  ? NeedsOptions<T, O> extends true
    ? [] & { readonly [K in NeededNames<T, O>]: Opts[K & keyof Opts] }
    : []
  : A extends never
    ? A
    : []
export type Bindings<T, S extends Snapshot = Snapshot, CN extends string = ChildNames<T>> = [
  CN,
] extends [never]
  ? { readonly children?: never }
  : RequiredChildNames<T, CN> extends infer RC extends string
    ? [RC] extends [never]
      ? {
          readonly children?: {
            readonly [N in CN]?: ChildSettings<Member<T, N>, ChildSource<T, N, S>>
          }
        }
      : {
          readonly children: {
            readonly [N in RC]: ChildSettings<Member<T, N>, ChildSource<T, N, S>>
          } & {
            readonly [N in Exclude<CN, RC>]?: ChildSettings<Member<T, N>, ChildSource<T, N, S>>
          }
        }
    : never

type ChildMember = { name: string; model: RuntimeModel; done: Record<string, Outcome> }

type Shape = {
  members: ChildMember[]
  targets: Record<string, Outcome>
  when?: ((data: unknown) => boolean) | undefined
  keys?: ((data: unknown) => Iterable<Key>) | undefined
  finish: (results: Record<string, Node>, key?: Key) => Event
}

function each(this: Pick<ChildPlan, "members">) {
  return this.members
}

// A group expands once per row. Register each edge there, and bind one runner per owner.
export function declare(build: (name: string) => Shape) {
  function register(context: Context) {
    const { name, state, flow, jobs, scope, resolve } = context
    flow.mount = mount
    const children = (flow.children ??= new Map())
    const from = scope ?? new Set([state])
    const { members, targets, when, keys, finish } = build(name)
    const shared = children.has(members[0]!.name)
    for (const member of members) {
      const other = children.get(member.name)
      if (other && other !== from) invalid("Conflicting child " + member.name)
      for (const exit of Object.keys(member.done))
        if (!member.model.states.includes(exit)) invalid("Unknown child state " + exit)
      children.set(member.name, from)
    }
    for (const [event, target] of Object.entries(targets)) {
      reply(context, {
        event,
        carries: true,
        choice: target,
        owner: from,
      })
    }
    if (shared) return
    jobs.push(
      Object.freeze({
        kind: "child",
        name,
        when,
        keys,
        // A saved completion must refer to the same destination as its private edge.
        members: members.map((member) => ({
          ...member,
          done: Object.fromEntries(
            Object.entries(member.done).map(([exit, target]) => [
              exit,
              choices(target, name).map(({ to, map }) => ({
                to: to !== null && resolve ? resolve(to) : to,
                mapped: !!map,
              })),
            ]),
          ),
        })),
        ...home(context),
        items: keys ? perKey(keys) : each,
        replies: Object.freeze(Object.keys(targets)),
        finish,
      }),
    )
  }
  return register
}
