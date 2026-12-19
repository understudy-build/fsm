import { choices, expand } from "./graph.js"
import { mount } from "./mount.js"
import type { Node } from "./tree.js"
import type { Observable, ActorRef, Key } from "./actor.js"
import {
  select,
  reply,
  type CellValues,
  type Choice,
  type Context,
  type Outcome,
  type Keys,
  type RawNames,
} from "./activity.js"
import type { Item } from "./batch.js"
import type { Delivery } from "./edge.js"
import type { Machine } from "./machine.js"
import {
  invalid,
  type StateOf,
  type Tagged,
  type Transition,
  type Untagged,
  type Variant,
} from "./model.js"
import type { Tasks, Watches } from "./work.js"

/** Borrowed handles expose declared children at every depth. */
export interface ChildRef<S extends Tagged, E extends Tagged, T, out O extends Tagged, out R>
  extends ActorRef<S, E, T, O, R>, Observable<S> {
  readonly children: Children<T>
}
export type ChildOf<M> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? ChildRef<S, Exclude<E, { _tag: P }>, T, O, R>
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
  readonly keyType?: KBox
  readonly conditional?: Cond
}
type Members = Record<string, readonly [unknown, string]>
export interface Join<P extends Members = Members, D extends string = string> {
  readonly kind: "join"
  readonly [expand]: (context: never) => void
  readonly members: P
  readonly done: D
}
export type Results<P extends Members> = {
  readonly [N in keyof P]: Extract<StateOf<P[N][0]>, { _tag: P[N][1] }>
}
type Joined<Row> = {
  [N in Keys<Row, "join">]: Row[N] extends Join<infer P, infer D>
    ? {
        event: { readonly _tag: `${N}.done` } & Results<P>
        target: D
      }
    : never
}[Keys<Row, "join">]
export type Completions<Row> = [
  Row extends unknown ? Extract<Row[keyof Row & string], { readonly kind: "child" | "join" }> : never,
] extends [never]
  ? never
  : | Joined<Row>
    | {
        [N in Keys<Row, "child">]: Row[N] extends Child<infer M, infer D, infer _S, infer KBox, boolean>
          ? [KBox] extends [never]
            ? {
                [L in keyof D & string]: {
                  event: { readonly _tag: `${N}.done.${L}` } & Untagged<
                    Extract<StateOf<M>, { _tag: L }>
                  >
                  target: D[L]
                }
              }[keyof D & string]
            : KBox extends readonly [infer K]
              ? {
                  [L in keyof D & string]: {
                    event: {
                      readonly _tag: `${N}.done.${L}`
                      readonly value: Item<K, Extract<StateOf<M>, { _tag: L }>>
                    }
                    target: D[L]
                  }
                }[keyof D & string]
              : never
          : never
      }[Keys<Row, "child">]
export type DeclarationOf<T, N, Kind = Child> = {
  [F in keyof T]: N extends keyof T[F] ? Extract<T[F][N], Kind> : never
}[keyof T]
type RowJoins<Row, Except> = [Extract<Row[keyof Row & string], { readonly kind: "join" }>] extends [
  never,
]
  ? never
  : {
      [K in Exclude<keyof Row & string, Except>]: Row[K] extends Join<infer P, infer _D> ? P : never
    }[Exclude<keyof Row & string, Except>]
type Joins<T, Except = never> = { [F in keyof T]: RowJoins<T[F], Except> }[keyof T]
type JoinedNames<P> = P extends unknown ? keyof P & string : never
export type RowChildNames<Row> = [
  Extract<Row[keyof Row & string], { readonly kind: "child" | "join" }>,
] extends [never]
  ? never
  : Keys<Row, "child"> | JoinedNames<RowJoins<Row, never>>
export type RawChildNames<T, Except = never> = RawNames<T, "child"> | JoinedNames<Joins<T, Except>>
export type ChildNames<T, Except = never> = [
  Extract<CellValues<T>, { readonly kind: "child" | "join" }>,
] extends [never]
  ? never
  : RawChildNames<T, Except>
type JoinedModel<P, N> = P extends Members ? (N extends keyof P ? P[N][0] : never) : never
export type Member<T, N> = DeclarationOf<T, N>["model"] | JoinedModel<Joins<T>, N>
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

type ChildSource<T, N, S extends Tagged> =
  ChildKeyed<T, N> extends true
    ? ChildKey<T, N>
    : Variant<
        S,
        { [F in keyof T & string]: N extends RowChildNames<T[F]> ? F : never }[keyof T & string]
      >

type ServiceKinds<T> = Extract<
  CellValues<T>,
  { readonly kind: "task" | "watch" | "child" | "join" }
>["kind"]

type ChildSettings<M, Source> =
  M extends Machine<infer CS, infer CE, infer CO, infer CR, infer CT, infer _CI, infer _CP>
    ? ServiceKinds<CT> extends infer K extends string
      ? ([K] extends [never]
          ? { readonly tasks?: never; readonly watch?: never; readonly children?: never }
          : ("task" extends K ? { readonly tasks: Tasks<CS, CE, CT> } : { readonly tasks?: never }) &
              ("watch" extends K ? { readonly watch: Watches<CS, CT> } : { readonly watch?: never }) &
              ([Extract<K, "child" | "join">] extends [never]
                ? { readonly children?: never }
                : Bindings<CT, CS, RawChildNames<CT>>)) &
          ([CO] extends [never]
            ? { readonly onOutput?: never }
            : { readonly onOutput: Delivery<Extract<CO, Tagged>> }) & {
            readonly initial?: CS | ((source: Source) => CS)
            readonly onStep?: (record: Transition<CS, CE, CO, CR>) => void
            readonly onError?: (cause: unknown) => void
          }
      : never
    : never

type HasRequiredServices<M> =
  M extends Machine<infer _CS, infer _CE, infer CO, infer _CR, infer CT, infer _CI, infer _CP>
    ? [CO] extends [never]
      ? [RequiredBindings<CT>] extends [never]
        ? false
        : true
      : true
    : false
type RequiredChildNames<T, CN extends string = ChildNames<T>> = [CN] extends [never]
  ? never
  : {
      [N in CN]: HasRequiredServices<Member<T, N>> extends true ? N : never
    }[CN]
export type RequiredBindings<T, K extends string = ServiceKinds<T>> = [K] extends [never]
  ? never
  : [Extract<K, "task" | "watch">] extends [never]
    ? RequiredChildNames<T, RawChildNames<T>>
    : true
export type Bindings<T, S extends Tagged = Tagged, CN extends string = ChildNames<T>> = [CN] extends [
  never,
]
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

type RuntimeModel = Machine<Tagged, Tagged, Tagged, unknown, {}, unknown, never>
type ChildMember = { name: string; model: RuntimeModel; done: Record<string, Outcome> }

type Shape = {
  members: ChildMember[]
  targets: Record<string, Outcome>
  when?: ((state: Tagged) => boolean) | undefined
  keys?: ((state: Tagged) => Iterable<Key>) | undefined
  finish: (results: Record<string, Node>, key?: Key) => Tagged
}

// A group expands once per row. Register each edge there, and bind one runner per owner.
function declare(build: (name: string) => Shape) {
  function register(context: Context) {
    const { name, state, flow, jobs, scope, resolve } = context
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
        choice: target,
        data: "child",
        ...(keys && { field: "value" as const }),
        owner: from,
      })
    }
    if (shared) return
    jobs.push(
      Object.freeze({
        kind: "child",
        manage: mount,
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
        from,
        keeps: (tag: string) => scope !== undefined && scope.has(tag),
        replies: Object.freeze(Object.keys(targets)),
        finish,
      }),
    )
  }
  return register
}

type ChildDone<S, MS extends Tagged, KBox = never> = {
  readonly [Exit in MS["_tag"]]?: [KBox] extends [never]
    ? Choice<S, { readonly _tag: `${string}.done.${Exit}` } & Untagged<Extract<MS, { _tag: Exit }>>>
    : KBox extends readonly [infer K]
      ? Choice<S, Item<K, Extract<MS, { _tag: Exit }>>>
      : never
}
type ChildKeyField<S> = {
  [K in keyof S]-?: S[K] extends Iterable<Key> ? K & string : never
}[keyof S]
type ChildKeysArg<S> = ChildKeyField<S> | ((state: S) => Iterable<Key>)
type ChildKeyOf<S, I> = I extends (state: never) => Iterable<infer K extends Key>
  ? K
  : I extends keyof S
    ? S[I] extends Iterable<infer K extends Key>
      ? K
      : never
    : never

type ChildOptions<Parent, S extends Tagged, KBox = never> = {
  readonly when?: (state: Parent) => boolean
  readonly done?: ChildDone<Parent, S, KBox>
} & ([KBox] extends [never] ? { readonly keys?: never } : {})
type DoneOf<R> = R extends { readonly done: infer D } ? D : {}
type KeysOf<R> = R extends unknown ? keyof R : never
// A private reply needs a definite route on every declaration. Conditions
// belong in when, not in an optional map of completion handlers.
type FixedExits<R, S extends Tagged> = Record<Exclude<KeysOf<R>, "when" | "done">, never> &
  ("done" extends KeysOf<R>
    ? { readonly done: { [K in KeysOf<DoneOf<R>>]: K extends S["_tag"] ? unknown : never } }
    : unknown)
type HasWhen<R> = "when" extends KeysOf<R> ? true : false

export interface EachChild<M, S extends Tagged> {
  readonly each: {
    <Parent, const KI extends string | ((state: Parent) => Iterable<Key>)>(
      keys: KI & ChildKeysArg<Parent>,
    ): Child<M, {}, Parent, readonly [ChildKeyOf<Parent, KI>], false>
    <Parent, const KI extends string | ((state: Parent) => Iterable<Key>), const R extends object>(
      keys: KI & ChildKeysArg<Parent>,
      options: R &
        ChildOptions<Parent, S, readonly [ChildKeyOf<Parent, KI>]> &
        NoInfer<FixedExits<R, S>>,
    ): Child<M, NoInfer<DoneOf<R>>, Parent, readonly [ChildKeyOf<Parent, KI>], HasWhen<R>>
  }
}

function buildChild(
  model: RuntimeModel,
  options?: {
    readonly when?: (state: Tagged) => boolean
    readonly keys?: string | ((state: Tagged) => Iterable<Key>)
    readonly done?: Record<string, Outcome>
  },
) {
  const done = Object.freeze({ ...options?.done })
  const rawKeys = options?.keys
  const keys =
    typeof rawKeys === "string" ? (state: Tagged) => select(state, rawKeys) as Iterable<Key> : rawKeys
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
        const state = results[name]!.state
        return keys
          ? ({ _tag: prefix + state._tag, value: { id, value: state } } as Tagged)
          : { ...state, _tag: prefix + state._tag }
      },
    }
  })
  return { kind: "child", model, done, [expand]: register }
}

/** In a row, done maps child states to parent transitions. Use .each(keys, options) for keyed children. */
export function child<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
  M,
>(model: M & Machine<S, E, O, R, T, I, P>): Child<M, {}, unknown, never, false> & EachChild<M, S>
export function child<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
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
    readonly when?: (state: Tagged) => boolean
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
      keys: string | ((state: Tagged) => Iterable<Key>),
      eachOptions?: {
        readonly when?: (state: Tagged) => boolean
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
    ? readonly [P[K][0], S["_tag"]]
    : never
}

/** Wait for each named child to reach its selected state, in any order. */
export function join<const P extends Members, const D extends string>(
  members: P &
    CheckMembers<NoInfer<P>> &
    (keyof P extends never ? never : "_tag" extends keyof P ? never : unknown),
  done: D,
): Join<P, D>
export function join(members: Record<string, readonly [RuntimeModel, string]>, done: string): unknown {
  const items = Object.entries(members).map(([name, [model, exit]]) => ({
    name,
    model,
    done: { [exit]: done },
  }))
  if (!items.length || Object.hasOwn(members, "_tag")) invalid("Expected named join members")
  const register = declare((name) => {
    const event = name + ".done"
    return {
      members: items,
      targets: { [event]: done },
      finish(results) {
        return Object.fromEntries([
          ["_tag", event],
          ...items.map(({ name }) => [name, results[name]!.state]),
        ]) as Tagged
      },
    }
  })
  return { kind: "join", members, done, [expand]: register }
}
