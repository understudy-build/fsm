import { select, type Choice, type Field, type Outcome } from "./activity.js"
import type { ActorRef, Key } from "./actor.js"
import type { Item } from "./batch.js"
import { type Children, declare } from "./children.js"
import { expand } from "./graph.js"
import type { Machine } from "./machine.js"
import { message, type Event, type Snapshot, type Variant } from "./model.js"
import type { Observable } from "./session.js"
import type { RuntimeModel } from "./transition.js"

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
