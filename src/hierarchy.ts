import type { Bound, Declaration, Handler, Local, Scheduled } from "./activity.js"
import type { Timer } from "./after.js"
import type {
  CheckReach,
  Data,
  ResolveResults,
  Definition,
  EventNames,
  Inferred,
  Seed,
  Supplied,
  Valid,
} from "./author.js"
import type { Call } from "./call.js"
import type { Child } from "./child.js"
import type { DeclarationOf } from "./children.js"
import type { DataType } from "./data.js"
import type { Discard } from "./discard.js"
import type { compound } from "./graph.js"
import type { History } from "./history.js"
import type { Join } from "./join.js"
import type { IsNever, Single, Snapshot, StateAt, Variant } from "./model.js"
import type { State, StateRow } from "./on.js"
import type { Request } from "./task.js"
import type { Direct, Route } from "./to.js"
import type { Stream } from "./watch.js"
import type { Rule } from "./when.js"

/** A table entry whose states share events and work. */
export type Group<T = Definition, C = object> = {
  readonly [compound]: unknown
  readonly states: T
  readonly common: C
}
/** A group that names its entry state and puts its own name in front of its states. */
export type Compound<I = string, T = Definition, C = object> = Group<T, C> & { readonly initial: I }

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

/** Every name in front of a dot, which a state name also answers to. */
export type Prefixes<K extends string> = [Extract<K, `${string}.${string}`>] extends [never]
  ? never
  : K extends `${infer Head}.${infer Rest}`
    ? Head | `${Head}.${Prefixes<Rest>}`
    : never
/** The cases of V that a state name or a prefix covers. */
export type Matches<V, P extends string> = [
  Extract<keyof V & string, `${string}.${string}`>,
] extends [never]
  ? V[P & keyof V]
  : P extends keyof V
    ? V[P | Extract<keyof V & string, `${P}.${string}`>]
    : V[Extract<keyof V & string, `${P}.${string}`>]

/**
 * A table as TypeScript knows it before it reads the last mappers, which are unknown until then. It
 * infers nothing for a type parameter from such a table, but does for each cell of a mapped type.
 * Inference looks into both arms of a conditional type. The answer is always unknown, so that the
 * draft neither checks the table nor gives its cells a type.
 */
export type Draft<H> = [H] extends [never]
  ? unknown
  : [H, 0] extends [unknown, 1]
    ? Cells<H>
    : unknown
type Cells<H> = {
  readonly [F in keyof H]: H[F] & { readonly [J in keyof H[F]]: H[F][J] }
}

type Unread<R> = { [J in keyof R]: unknown extends R[J] ? J : never }[keyof R]
// A row of nothing but unread mappers is unknown as a whole.
type Read<H> = {
  [F in keyof H]: unknown extends H[F]
    ? {}
    : [Unread<H[F]>] extends [never]
      ? H[F]
      : Omit<H[F], Unread<H[F]>>
}
/**
 * What an unread mapper of a draft receives in a state without a declaration: the data that the work and
 * the start of the machine supply.
 *
 * TypeScript looks for the type of a cell in both arms of a conditional type when the row is an object
 * literal, and settles the condition first when the row is a call. So a row built by `on` or
 * `group`, which types its own cells, gets the neutral arm.
 */
export type Hints<H, I, D> = {
  readonly [F in keyof H]: [H, 0] extends [unknown, 1] ? HintRow<H, F, I, D> : object
}
type HintRow<H, F extends keyof H, I, D> = {
  readonly [J in string]: Hint<
    [H] extends [never] ? (F extends I ? Reads<D> : unknown) : HintData<H, F, I, D>
  >
}
// Work that learned of unknown data would stop reading its input from its own service.
type Hint<S> = Handler<S> | readonly Handler<S>[] | ([unknown] extends [S] ? never : Scheduled<S>)
// The tuple keeps TypeScript from working out what the data could be for any table.
type HintData<H, F, I, D> = [
  Supplied<DeclaredRows<Read<H>>, F & string, Sow<Enter<I, Entries<Read<H>>>, D>>,
] extends [infer S]
  ? Reads<S>
  : unknown
// A state without data gives its mappers the usual advice to declare some.
type Reads<S> = [S] extends [void] ? unknown : S

// Shared work is declared before the surrounding machine can infer a plain
// leaf's data. The flattened table checks each leaf against the shared handler.
export type Common<T, S = Stored<T[keyof T]>> = unknown extends S
  ? Record<string, Local<S>[string] | Bound>
  : Local<S>
type Stored<R> =
  R extends Group<infer T, unknown>
    ? Stored<T[keyof T]>
    : R extends Discard
      ? void
      : R extends State<infer S, unknown>
        ? S
        : unknown
type Inherit<Row, Common> = [keyof Common] extends [never]
  ? Row
  : Row & Omit<Common, keyof Row & string>
type Path<P extends string, K extends string> = P extends "" ? K : `${P}.${K}`
type First<Row, P extends string> =
  Row extends Compound<infer I extends string, infer T, unknown> ? First<At<T, I>, Path<P, I>> : P
// A flat group adds no segment, so its states are siblings of the group itself.
type At<T, I> = I extends keyof T
  ? T[I]
  : {
      [K in keyof T]: T[K] extends Compound
        ? never
        : T[K] extends Group<infer C, unknown>
          ? At<C, I>
          : never
    }[keyof T]
export type Locals<T> = {
  [K in keyof T & string]: T[K] extends Compound
    ? K
    : T[K] extends Group<infer Children, unknown>
      ? Locals<Children>
      : K
}[keyof T & string]

// The symbol distinguishes group nodes from rows with events called "states" or "initial".
type LeafNames<T, P extends string> = {
  [K in keyof T & string]: T[K] extends Group<infer Children, unknown>
    ? LeafNames<Children, Under<T[K], P, K>>
    : Path<P, K>
}[keyof T & string]
type Under<G, P extends string, K extends string> = G extends Compound ? Path<P, K> : P
type Groups<T, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends Group<infer Children, unknown>
    ? | {
          path: Path<P, K>
          entry: T[K] extends Compound ? First<T[K], Path<P, K>> : never
          leaves: LeafNames<Children, Under<T[K], P, K>>
        }
      | Groups<Children, Under<T[K], P, K>>
    : never
}[keyof T & string]
// Only a nested group names an entry state, so only a nested group is a destination.
type Entries<T> = { [G in Groups<T> as [G["entry"]] extends [never] ? never : G["path"]]: G }
type Memberships<T> = {
  readonly [G in Groups<T> as G["path"]]: Membership<G["leaves"]> &
    ([G["entry"]] extends [never] ? unknown : { readonly [entry]: G["entry"] })
}
type Resolve<K, Aliases> = K extends keyof Aliases ? Aliases[K] : K
type Enter<K, G> = K extends keyof G ? (G[K] extends { entry: infer I } ? I : never) : K
type Target<K, Aliases, Groups> = Enter<Resolve<K, Aliases>, Groups>
type Branch<B, A, G> = B extends string
  ? Target<B, A, G>
  : B extends { readonly to: null }
    ? B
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
type Cell<B, A, G> = B extends string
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
            : B extends Call<infer S, infer I, infer V, infer J>
              ? Call<S, I, V, Spec<J, A, G>>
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
type Row<R, A, G> =
  R extends DataType<infer S, infer I>
    ? StateRow<S, I>
    : [keyof R & string] extends [never]
      ? R
      : [keyof A | keyof G] extends [never]
        ? R
        : { [J in keyof R & string]: Cell<R[J], A, G> } & (R extends StateRow<infer S, infer I>
            ? StateRow<S, I>
            : R extends Discard
              ? Discard
              : {})
// A shared handler names its destination for every member, including the destination itself.
type Shareable<C> = C extends string ? Direct<C> : C
type Owned<R, P extends string> = {
  [J in keyof R]: R[J] extends Declaration ? R[J] & Scope<P> : Shareable<R[J]>
}
type Aliases<T, P extends string, Outer> = P extends ""
  ? Outer
  : Inherit<{ [K in Locals<T>]: Path<P, K> }, Outer>
type Leaves<T, G, P extends string = "", A = {}, Common = {}> = {
  [K in keyof T & string]: T[K] extends Group<infer Children, infer C>
    ? Under<T[K], P, K> extends infer Q extends string
      ? (Q extends P ? A : Aliases<Children, Q, A>) extends infer Inner
        ? Leaves<Children, G, Q, Inner, Inherit<Owned<Row<C, Inner, G>, Path<P, K>>, Common>>
        : never
      : never
    : { name: Path<P, K>; row: Inherit<Row<T[K], A, G>, Common> }
}[keyof T & string]
type LeavesByName<T> = { [L in Leaves<T, Entries<T>> as L["name"]]: L["row"] }
type Flat<T, Z = never> = ResolveResults<LeavesByName<T>, never, Z>
type Nested<T> = Extract<T[keyof T], { readonly [compound]: unknown }>
export type DeclaredRows<T> = [Nested<T>] extends [never] ? T : LeavesByName<T>
export type Table<T, I = never, D = never> = [Nested<T>] extends [never]
  ? ResolveResults<T, never, Sow<I, D>>
  : Flat<T, Sow<Enter<I, Entries<T>>, D>>
/** Starting data supplies a state that nothing else does. */
type Sow<I, D> = IsNever<I, D> extends true ? never : Seed<I, D>
/** Every state or group a machine can start in. */
export type Initial<T> =
  | (keyof Table<T> & string)
  | ([Nested<T>] extends [never] ? never : keyof Entries<T> & string)
/** The stored data of the state where the machine starts. */
export type InitialData<T, I, D = never> =
  InitialRow<T, I, D> extends { readonly "(regions)": unknown } ? void : Data<InitialRow<T, I, D>>
export type InitialRow<T, I, D = never> = [Nested<T>] extends [never]
  ? Table<T, I, D>[I & keyof Table<T, I, D>]
  : Table<T, I, D>[Enter<I, Entries<T>> & keyof Table<T, I, D>]
export type Names<T> = EventNames<Table<T>>
type Conflicts<Row, Parent> = {
  [K in keyof Row & keyof Parent & string]: Extract<Row[K] | Parent[K], Declaration> extends never
    ? never
    : K
}[keyof Row & keyof Parent & string]
type ConflictsAt<Entry, Parent = {}> =
  Entry extends Group<infer Children, infer Common>
    ? | Conflicts<Common, Parent>
      | {
          [K in keyof Children]: ConflictsAt<Children[K], Inherit<Common, Parent>>
        }[keyof Children]
    : Conflicts<Entry, Parent>
// A flat group and its states share the names of the level around it.
type Claims<T, K extends keyof T = keyof T> = {
  [J in K & string]: T[J] extends Compound
    ? J
    : T[J] extends Group<infer Children, unknown>
      ? J | Claims<Children>
      : J
}[K & string]
type RepeatsAt<T, K extends keyof T> =
  T[K] extends Group<infer Children, unknown>
    ? | { [J in keyof Children]: RepeatsAt<Children, J> }[keyof Children]
      | (T[K] extends Compound
          ? never
          : Extract<Claims<Children>, K | Claims<T, Exclude<keyof T, K>>>)
    : never
// Dots only separate the names of nested groups.
type DottedAt<T, K extends keyof T> =
  | Extract<K, "" | `${string}.${string}`>
  | (T[K] extends Group<infer Children, unknown>
      ? { [J in keyof Children]: DottedAt<Children, J> }[keyof Children]
      : never)
type InvalidNames<T, K extends keyof T> =
  | ConflictsAt<T[K]>
  | RepeatsAt<T, K>
  | ([keyof Entries<T>] extends [never] ? never : DottedAt<T, K>)

// Checks run on the flat table. Report a problem where the author wrote the cell.
type Denied<Row, J> = J extends keyof Row ? (unknown extends Row[J] ? never : [Row[J]]) : never
type Blame<T, V, J, P extends string> = {
  [K in keyof T & string]: T[K] extends Group<infer Children, infer C>
    ? J extends keyof C
      ? never
      : Blame<Children, V, J, Under<T[K], P, K>>
    : J extends keyof T[K]
      ? never
      : Denied<V[Path<P, K> & keyof V], J>
}[keyof T & string]
// Every member rejects a bad shared cell. The tuple keeps them apart from an alias, so an editor
// prints the message instead of `Blame<...>`.
type LocatedAt<T, K extends keyof T & string, V, P extends string, Common> =
  T[K] extends Group<infer Children, infer C>
    ? {
        readonly states: Located<Children, V, Under<T[K], P, K>, Common | keyof C>
        readonly common: {
          readonly [J in keyof C]: Blame<Children, V, J, Under<T[K], P, K>> extends infer X
            ? [X] extends [never]
              ? unknown
              : X extends readonly [infer Problem]
                ? Problem
                : never
            : never
        }
      }
    : Path<P, K> extends keyof V
      ? [V[Path<P, K>]] extends [never]
        ? never
        : Omit<V[Path<P, K>], Exclude<Common, keyof T[K]> & string>
      : unknown
type Located<T, V, P extends string = "", Common = never> = {
  readonly [K in keyof T & string]: LocatedAt<T, K, V, P, Common>
}
type CheckEntry<T, K extends keyof T & string, V, R = Flat<T>> = [InvalidNames<T, K>] extends [
  never,
]
  ? R extends V
    ? unknown
    : LocatedAt<T, K, V, "", never>
  : { readonly invalidStateOrActivityName: InvalidNames<T, K> }
// TypeScript resolves both arms of a conditional type for a generic table, but waits to read a
// mapped type. Keep both checks mapped over plain keys, so that a machine without groups never
// pays for them.
type CheckLayout<T, I, R> = {
  readonly [K in keyof T & string]: CheckEntry<T, K, Valid<R, Enter<I, Entries<T>>>, R>
}
/** Check a table whose actors start in I, or in one of X. */
export type CheckTree<T, I, D = never, X = never> = [Nested<T>] extends [never]
  ? Valid<Table<T, I, D>, I | X>
  : CheckLayout<T, I | X, Table<T, I, D>>
type Saved<C> = C extends readonly [History<infer P>, unknown] ? P : never
type HistoryNames<R> = { [K in keyof R]: Saved<R[K][keyof R[K]]> }[keyof R]
// Declared here, not imported: an exported alias would appear in the declarations an app emits,
// and drag every flattened row with it.
type States<T> = { [K in keyof T & string]: StateAt<K, Data<T[K]>> }[keyof T & string]
type Remembered<R, S extends Snapshot = States<R>, N extends string = HistoryNames<R>> = [
  N,
] extends [never]
  ? S
  : S & {
      readonly history?: { readonly [G in N]?: Variant<S, `${G}.${string}`> }
    }
declare const entry: unique symbol
export type Entry<G> = G extends { readonly [entry]: infer K } ? K : never
/** The membership checks that a table adds to its machine. */
export type GroupsOf<T> = [Nested<T>] extends [never] ? undefined : Memberships<T>
/** Check a table against a contract. `Rows` holds every declared state and `V` the problems found. */
export type CheckContract<T, Rows, V, Starts> = [Nested<T>] extends [never]
  ? T extends Rows
    ? T extends V
      ? CheckReach<T, Starts>
      : V
    : Rows
  : {
      readonly [K in keyof T & string]: K extends keyof Entries<T>
        ? never
        : T[K] extends Group
          ? CheckEntry<T, K, Problems<Flat<T>, V, Starts>> &
              MissingStates<Exclude<keyof Rows, keyof Flat<T>>>
          : CheckEntry<T, K, Problems<Flat<T>, V, Starts>>
    }
type Problems<T, V, Starts> = T extends V ? CheckReach<T, Starts> : V
type MissingStates<K> = [K] extends [never] ? unknown : { readonly missingState: K }
/**
 * A machine with groups. An exported machine is written to declarations as this alias of its table,
 * and not as its flat rows. Memberships are an argument of `Machine`, because a type that wraps it
 * makes every caller infer from it member by member.
 */
export type Chart<T, I, P extends string, D = never> = Inferred<
  Table<T, I, D>,
  Enter<I, Entries<T>>,
  P,
  Remembered<Table<T, I, D>>,
  Memberships<T>
>
export type Built<T, I, P extends string = never, D = never> = [Nested<T>] extends [never]
  ? Inferred<Table<T, I, D>, I, P>
  : Chart<T, I, P, D>
