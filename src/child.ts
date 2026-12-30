import {
  home,
  reply,
  type ChildPlan,
  type Choice,
  type Context,
  type Field,
  type Keys,
  type KindOf,
  type Kinds,
  type Names,
  type Outcome,
  type ServiceKinds,
} from "./activity.js"
import type { Observable, ActorRef, Key } from "./actor.js"
import type { Item } from "./batch.js"
import type { LoanOptions, Loans } from "./borrow.js"
import type { Delivery, Emission, Refusal } from "./edge.js"
import { choices, expand } from "./graph.js"
import { select } from "./loan.js"
import type { Machine, RuntimeModel } from "./machine.js"
import {
  invalid,
  message,
  type Event,
  type EventAt,
  type Input,
  type IsNever,
  type Snapshot,
  type StateOf,
  type Variant,
} from "./model.js"
import { mount } from "./mount.js"
import { perKey } from "./select.js"
import type { Node } from "./tree.js"
import type {
  CheckOptions,
  OptionKeys,
  TaskOptions,
  RequiredTasks,
  RequiredWatches,
  WatchOptions,
} from "./work.js"

/** Borrowed handles expose declared children at every depth. */
export interface ChildRef<out S extends Snapshot, in out E extends Event, in out T, O, out R>
  extends ActorRef<S, E, T, O, R>, Observable<S> {
  readonly children: Children<T>
}
export type ChildOf<M> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? ChildRef<S, Exclude<E, { type: P }>, T, O, R>
    : never

export interface Child<
  M = unknown,
  D = unknown,
  S = never,
  KBox = unknown,
  Cond extends boolean = boolean,
> {
  readonly kind: "child"
  readonly [expand]: (context: never) => void
  readonly model: M
  readonly done: D
  readonly source?: (state: S) => void
  // Without exactOptionalPropertyTypes, KBox | undefined would infer a never as undefined.
  readonly keyType?: () => KBox
  readonly conditional?: Cond
}
type Members = Record<string, readonly [unknown, string]>
/** What a decision of the regions can report, whichever of them made it. */
export type Decision<Site, O, R> =
  | Emission<void, O>
  | (IsNever<Site, R> extends true ? never : Refusal<R>)
/** The regions of a state, each with the handle, the view and the services of a child. */
export interface Parallel<P = Members, D = unknown> {
  readonly kind: "parallel"
  readonly [expand]: (context: never) => void
  readonly members: P
  readonly map: (data: never) => D
}
/** A region decides its own tasks and timers. Its replies carry its name, and stay private. */
export type RegionReplies<P> = {
  [N in keyof P & string]: P[N] extends readonly [
    Machine<infer _S, infer E, infer _O, infer _R, infer _T, infer _I, infer X>,
    unknown,
  ]
    ? Prefixed<N, Extract<E, { type: X }>>
    : never
}[keyof P & string]
type Prefixed<N extends string, E> = E extends { readonly type: infer K extends string }
  ? EventAt<`${N}.${K}`, E["data" & keyof E]>
  : never
export interface Join<P extends Members = Members, D extends string = string> {
  readonly kind: "join"
  readonly [expand]: (context: never) => void
  readonly members: P
  readonly done: D
}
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
function declare(build: (name: string) => Shape) {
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

type ChildDone<S, MS extends Snapshot, KBox = never> = {
  readonly [L in MS["state"]]?: Choice<
    S,
    [KBox] extends [never]
      ? Variant<MS, L>["data"]
      : KBox extends readonly [infer K]
        ? Item<K, Variant<MS, L>["data"]>
        : never
  >
}
type ChildKeyField<S> = {
  [K in Field<S>]: S[K] extends Iterable<Key> ? K : never
}[Field<S>]
type ChildKeysArg<S> = ChildKeyField<S> | ((data: S) => Iterable<Key>)
// A function already has its type from the constraint of I. A second one would leave its parameter without.
type Selector<I, Keys> = I extends string ? Keys : unknown
type ChildKeyOf<S, I> = I extends (data: never) => Iterable<infer K extends Key>
  ? K
  : I extends keyof S
    ? S[I] extends Iterable<infer K extends Key>
      ? K
      : never
    : never

type ChildOptions<Parent, S extends Snapshot, KBox = never> = {
  readonly when?: (data: Parent) => boolean
  readonly done?: ChildDone<Parent, S, KBox>
} & ([KBox] extends [never] ? { readonly keys?: never } : {})
type DoneOf<R> = R extends { readonly done: infer D } ? D : {}
type KeysOf<R> = R extends unknown ? keyof R : never
// A private reply needs a definite route on every declaration. Conditions
// belong in when, not in an optional map of completion handlers.
type FixedExits<R, S extends Snapshot> = Record<Exclude<KeysOf<R>, "when" | "done">, never> &
  ("done" extends KeysOf<R>
    ? { readonly done: { [K in KeysOf<DoneOf<R>>]: K extends S["state"] ? unknown : never } }
    : unknown)
type HasWhen<R> = "when" extends KeysOf<R> ? true : false

export interface EachChild<M, S extends Snapshot> {
  readonly each: {
    <Parent, const KI extends string | ((data: Parent) => Iterable<Key>)>(
      keys: KI & Selector<KI, ChildKeysArg<Parent>>,
    ): Child<M, {}, Parent, readonly [ChildKeyOf<Parent, KI>], false>
    <Parent, const KI extends string | ((data: Parent) => Iterable<Key>), const R extends object>(
      keys: KI & Selector<KI, ChildKeysArg<Parent>>,
      options: R &
        ChildOptions<Parent, S, readonly [ChildKeyOf<Parent, KI>]> &
        NoInfer<FixedExits<R, S>>,
    ): Child<M, NoInfer<DoneOf<R>>, Parent, readonly [ChildKeyOf<Parent, KI>], HasWhen<R>>
  }
}

function buildChild(
  model: RuntimeModel,
  options?: {
    readonly when?: (data: unknown) => boolean
    readonly keys?: string | ((data: unknown) => Iterable<Key>)
    readonly done?: Record<string, Outcome>
  },
) {
  const done = Object.freeze({ ...options?.done })
  const rawKeys = options?.keys
  const keys =
    typeof rawKeys === "string"
      ? (data: unknown) => select(data, rawKeys) as Iterable<Key>
      : rawKeys
  const when = options?.when
  const register = declare((name) => {
    const prefix = name + ".done."
    return {
      members: [{ name, model, done }],
      targets: Object.fromEntries(
        Object.entries(done).map(([exit, target]) => [prefix + exit, target]),
      ),
      when,
      keys,
      finish(results, id) {
        const { state, data } = results[name]!
        return message(prefix + state, keys ? { id, value: data } : data)
      },
    }
  })
  return { kind: "child", model, done, [expand]: register }
}

/** In a row, done maps child states to parent transitions. Use .each(keys, options) for keyed children. */
export function child<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"], M>(
  model: M & Machine<S, E, O, R, T, I, P>,
): Child<M, {}, unknown, never, false> & EachChild<M, S>
export function child<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  I,
  P extends E["type"],
  M,
  Parent,
  const Opts extends object,
>(
  model: M & Machine<S, E, O, R, T, I, P>,
  options: Opts & ChildOptions<Parent, S> & NoInfer<FixedExits<Opts, S>>,
): Child<M, NoInfer<DoneOf<Opts>>, Parent, never, HasWhen<Opts>>
export function child(
  model: RuntimeModel,
  options?: {
    readonly when?: (data: unknown) => boolean
    readonly done?: Record<string, Outcome>
  },
): unknown {
  const decl = buildChild(
    model,
    options
      ? {
          ...(options.when !== undefined && { when: options.when }),
          ...(options.done !== undefined && { done: options.done }),
        }
      : undefined,
  )
  if (options !== undefined) return decl
  return Object.assign(decl, {
    each(
      keys: string | ((data: unknown) => Iterable<Key>),
      eachOptions?: {
        readonly when?: (data: unknown) => boolean
        readonly done?: Record<string, Outcome>
      },
    ) {
      return buildChild(model, { ...eachOptions, keys })
    },
  })
}

type CheckMembers<P extends Members> = {
  [K in keyof P]: P[K][0] extends Machine<
    infer S,
    infer _E,
    infer _O,
    infer _R,
    infer _T,
    infer _I,
    infer _P
  >
    ? readonly [P[K][0], S["state"]]
    : never
}

/** Wait for each named child to reach its selected state, in any order. */
export function join<const P extends Members, const D extends string>(
  members: P & CheckMembers<NoInfer<P>> & (keyof P extends never ? never : unknown),
  done: D,
): Join<P, D>
export function join(
  members: Record<string, readonly [RuntimeModel, string]>,
  done: string,
): unknown {
  const items = Object.entries(members).map(([name, [model, exit]]) => ({
    name,
    model,
    done: { [exit]: done },
  }))
  if (!items.length) invalid("Expected named join members")
  const register = declare((name) => {
    const event = name + ".done"
    return {
      members: items,
      targets: { [event]: done },
      finish(results) {
        return message(
          event,
          Object.fromEntries(items.map(({ name }) => [name, results[name]!.data])),
        )
      },
    }
  })
  return { kind: "join", members, done, [expand]: register }
}
