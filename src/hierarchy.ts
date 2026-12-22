import type { Start as Workflow } from "./request.js"
import type { Rule } from "./automatic.js"
import type { Data, Definition, EventNames, Inferred, Valid } from "./author.js"
import type { Child, Join, DeclarationOf } from "./child.js"
import type { Declaration, Request, Timer } from "./activity.js"
import type { Stream } from "./watch.js"
import type { Direct, Route } from "./edge.js"
import type { Single, Snapshot, StateAt, StateOf, Variant } from "./model.js"
import type { History } from "./scope.js"
import type { compound } from "./graph.js"

export type Compound<I = string, T = Definition, C = object> = {
  readonly [compound]: unknown
  readonly initial: I
  readonly states: T
  readonly common: C
}

// A negative membership check rules out every state in K. Widening K or calling on a union
// of groups would incorrectly rule out extra states when the predicate returns false.
declare const members: unique symbol
export type Membership<K extends string> = GroupCheck<K, K>
export type GroupCheck<K extends string, Input = never> = {
  readonly [members]: (name: Input) => K
  readonly names: readonly [K, ...K[]]
  readonly matches: {
    <Self extends GroupCheck<K, Input>, S extends Snapshot>(
      this: [Single<Self["names"]>] extends [never] ? never : Self,
      state: S,
    ): state is S & { readonly state: K }
    (state: Snapshot): boolean
  }
}

// A shared handler names its destination for every member, including the destination itself.
type Shareable<C> = C extends string ? Direct<C> : C
type GroupCommon<Common, P extends string> = [Extract<Common[keyof Common], Declaration | P>] extends [
  never,
]
  ? Common
  : {
      [K in keyof Common]: Common[K] extends Declaration ? Common[K] & Scope<P> : Shareable<Common[K]>
    }
export type Group<T, Common, C = GroupCommon<Common, keyof T & string>> = Membership<
  keyof T & string
> & {
  readonly states: { [F in keyof T]: Inherit<T[F], C> }
}
type Inherit<Row, Common> = [keyof Common] extends [never] ? Row : Row & Omit<Common, keyof Row>
type Path<P extends string, K extends string> = P extends "" ? K : `${P}.${K}`
type First<Row, P extends string> =
  Row extends Compound<infer I extends string, infer T, unknown> ? First<T[I & keyof T], Path<P, I>> : P

// The symbol distinguishes group nodes from rows with events called "states" or "initial".
type LeafNames<T, P extends string> = {
  [K in keyof T & string]: T[K] extends Compound<string, infer Children, unknown>
    ? LeafNames<Children, Path<P, K>>
    : Path<P, K>
}[keyof T & string]
type Groups<T, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends Compound<string, infer Children, unknown>
    ? | { path: Path<P, K>; entry: First<T[K], Path<P, K>>; leaves: LeafNames<Children, Path<P, K>> }
      | Groups<Children, Path<P, K>>
    : never
}[keyof T & string]
type Entries<T> = { [G in Groups<T> as G["path"]]: G }
type Resolve<K, Aliases> = K extends keyof Aliases ? Aliases[K] : K
type Enter<K, G> = K extends keyof G ? (G[K] extends { entry: infer I } ? I : never) : K
type Target<K, Aliases, Groups> = Enter<Resolve<K, Aliases>, Groups>
type Branch<B, A, G> = B extends string
  ? Target<B, A, G>
  : B extends Direct<infer K extends string>
    ? Direct<Target<K, A, G> & string>
    : B extends Route<infer S, infer E, infer K, infer D>
      ? Route<S, E, Target<K, A, G> & (string | null), D>
      : B extends readonly unknown[]
        ? { [K in keyof B]: Branch<B[K], A, G> }
        : B
type Spec<J, A, G> = {
  [K in keyof J]: K extends "match"
    ? { [L in keyof J[K]]: Branch<J[K][L], A, G> }
    : K extends "done" | "fail" | "each"
      ? Branch<J[K], A, G>
      : J[K]
}
// History compiles to an ordered choice: try the saved leaf, then the
// initial leaf with its ordinary input. Both paths dispatch synchronously.
type Resume<P, G> = P extends keyof G
  ? G[P] extends { entry: infer I; leaves: infer K extends string }
    ? readonly [Route<unknown, unknown, K, never> & History<P & string>, I]
    : never
  : { readonly unknownGroup: P }
type ResolveRow<T, A, G> = { [K in keyof T]: Target<T[K], A, G> }
type Cell<B, A, G> =
  B extends Workflow<infer C, infer P extends { until: readonly string[] }>
    ? Workflow<Branch<C, A, G>, { until: ResolveRow<P["until"], A, G> }>
    : B extends string
      ? Target<B, A, G>
      : B extends { readonly to: string | null }
        ? Branch<B, A, G>
        : B extends History<infer K>
          ? Resume<Resolve<K, A>, G>
          : B extends Declaration
            ? B extends { readonly kind: "task" }
              ? B extends Request<infer S, infer V, infer J, infer P>
                ? Request<S, V, Spec<J, A, G>, P>
                : B
              : B extends { readonly kind: "watch" }
                ? B extends Stream<infer S, infer V, infer J>
                  ? Stream<S, V, Spec<J, A, G>>
                  : B
                : B extends { readonly kind: "when" }
                  ? B extends Rule<infer C, infer S>
                    ? Rule<Branch<C, A, G>, S>
                    : B
                  : B extends { readonly kind: "timer" }
                    ? B extends Timer<infer C, infer S>
                      ? Timer<Branch<C, A, G>, S>
                      : B
                    : B extends Child<infer M, infer D, infer S, infer K, infer Cond>
                      ? Child<M, { [L in keyof D]: Branch<D[L], A, G> }, S, K, Cond>
                      : B extends Join<infer M, infer D>
                        ? Join<M, Target<D, A, G> & string>
                        : B
            : Branch<B, A, G>

// A shared declaration becomes a private event on each leaf, with a single service binding.
declare const owner: unique symbol
export type Scope<P extends string> = { readonly [owner]: P }
export type Shared<T, F extends keyof T, J, Kind extends string> = J extends keyof T[F]
  ? T[F][J] extends Scope<infer P>
    ? [DeclarationOf<T, J, { kind: Kind }>] extends [Scope<P>]
      ? true
      : false
    : false
  : false
type Row<R, A, G, P extends string = ""> = [keyof R] extends [never]
  ? {}
  : {
      [J in keyof R]: J extends string
        ? P extends ""
          ? R[J] extends Scope<infer Owner>
            ? Cell<R[J], A, G> & Scope<Resolve<Owner, A> & string>
            : Cell<R[J], A, G>
          : R[J] extends Declaration
            ? Cell<R[J], A, G> & Scope<P>
            : Shareable<Cell<R[J], A, G>>
        : R[J]
    }
type Aliases<T, P extends string, Outer> = P extends ""
  ? Outer
  : Inherit<{ [K in keyof T & string]: Path<P, K> }, Outer>
type Leaves<T, G, P extends string = "", Outer = {}, Common = {}, A = Aliases<T, P, Outer>> = {
  [K in keyof T & string]: T[K] extends Compound<string, infer Children, infer C>
    ? Leaves<
        Children,
        G,
        Path<P, K>,
        A,
        [keyof C] extends [never]
          ? Common
          : Inherit<Row<C, Aliases<Children, Path<P, K>, A>, G, Path<P, K>>, Common>
      >
    : { name: Path<P, K>; row: Inherit<Row<T[K], A, G>, Common> }
}[keyof T & string]
type Flat<T> = { [L in Leaves<T, Entries<T>> as L["name"]]: L["row"] }
type Nested<T> = Extract<T[keyof T], { readonly [compound]: unknown }>
export type Table<T> = [Nested<T>] extends [never] ? T : Flat<T>
/** Every state or group a machine can start in. */
export type Initial<T> =
  | (keyof Table<T> & string)
  | ([Nested<T>] extends [never] ? never : keyof Entries<T> & string)
type Leaf<T, I> = [Nested<T>] extends [never] ? I : Enter<I, Entries<T>>
/** The stored data of the state where the machine starts. */
export type InitialData<T, I> = Data<Table<T>[Leaf<T, I> & keyof Table<T>]>
export type Names<T> = EventNames<Table<T>>
type Conflicts<Row, Parent> = {
  [K in keyof Row & keyof Parent & string]: Extract<Row[K] | Parent[K], Declaration> extends never
    ? never
    : K
}[keyof Row & keyof Parent & string]
type InvalidNames<T, Parent = {}> = {
  [K in keyof T & string]: K extends "" | `${string}.${string}`
    ? K
    : T[K] extends Compound<string, infer Children, infer Common>
      ? Conflicts<Common, Parent> | InvalidNames<Children, Inherit<Common, Parent>>
      : Conflicts<T[K], Parent>
}[keyof T & string]
type CheckLayoutWith<V> = unknown extends V ? unknown : { readonly invalidHierarchy: V }
type CheckLayout<T, R = Flat<T>> = [InvalidNames<T>] extends [never]
  ? CheckLayoutWith<Valid<R>>
  : { readonly invalidStateOrActivityName: InvalidNames<T> }
export type CheckTree<T> = [Nested<T>] extends [never] ? Valid<T> : CheckLayout<T>
type Saved<C> = C extends readonly [History<infer P>, unknown] ? P : never
type HistoryNames<R> = { [K in keyof R]: Saved<R[K][keyof R[K]]> }[keyof R]
// Declared here, not imported: an exported alias would appear in the declarations an app emits,
// and drag every flattened row with it.
type States<T> = { [K in keyof T & string]: StateAt<K, Data<T[K]>> }[keyof T & string]
type Remembered<R, S extends Snapshot = States<R>, N extends string = HistoryNames<R>> = [N] extends [
  never,
]
  ? S
  : S & {
      readonly history?: { readonly [G in N]?: Variant<S, `${G}.${string}`> }
    }
declare const domain: unique symbol
export type Domain<M> = M extends { readonly [domain]: infer S extends Snapshot } ? S : StateOf<M>
declare const entry: unique symbol
export type Entry<G> = G extends { readonly [entry]: infer K } ? K : never
interface ChartFrom<F, E, I, P extends string> extends Inferred<F, Enter<I, E>, P, Remembered<F>> {
  readonly [domain]: States<F>
  readonly groups: {
    readonly [G in keyof E & string]: Membership<Extract<keyof F, `${G}.${string}`>> & {
      readonly [entry]: Enter<G, E>
    }
  }
}
export interface Chart<T, I, P extends string> extends ChartFrom<Flat<T>, Entries<T>, I, P> {}
export type Built<T, I, P extends string = never> = [Nested<T>] extends [never]
  ? Inferred<T, I, P>
  : Chart<T, I, P>
