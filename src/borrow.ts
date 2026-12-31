import type { Branches, CellValues, Choice, Field, Kinds, Provider } from "./activity.js"
import type { Call } from "./call.js"
import type { Fits, Say } from "./model.js"
import type { Needed, Resource } from "./resource.js"
import type { Supply } from "./slot.js"
import type { Route } from "./to.js"

/**
 * Why borrowed work failed. `unavailable` means that a call found nothing to act on, so it did not start.
 * After `lost` nobody knows whether the work took effect.
 */
export type Fault = { readonly kind: "lost" } | { readonly kind: "failed"; readonly cause: unknown }
/** Several calls can be open at once, so a failure carries the input of its own. */
export type CallFault<I = unknown> = ({ readonly kind: "unavailable" } | Fault) & {
  readonly input: I
}
export type Key<K, I> = [K] extends [never]
  ? { readonly at?: never }
  : { /** Which one to borrow. */ readonly at: (input: I) => K }
export type CallSpec<S, I, V, F> = {
  /** Calls with one key are one intent: a new one replaces the last. By default they all are. */
  readonly key?: (input: I) => unknown
  readonly done?: Choice<S, V>
  /** Without it, a failure goes to `onError`. */
  readonly fail?: Choice<S, F>
}
// A list of branches also has a map method. An overload with a single route gives its mapper the
// result of the function in the same call, as `run` does.
export type Mapped<S, V, D> = { readonly done: Route<NoInfer<S>, V, string | null, D> }
export type InputOf<S, F> = [F] extends [never] ? S : S[F & keyof S]
export type Input<S, F> = { readonly input?: F & Field<S> }
export type With<I> = { /** What the declaration selects with `input`. */ readonly input: I }

type NeedIn<C> = C extends { readonly spec: Provider<{ readonly needs: infer N }> } ? N : never
type NameOf<N> = N extends Needed<infer Name extends string> ? Name : never
/** The name of everything that the work of a table borrows. */
export type Loans<T> = [Kinds<T> & ("task" | "watch" | "call")] extends [never]
  ? never
  : NameOf<NeedIn<CellValues<T>>>
type SupplyOf<N> =
  N extends Needed<string, infer V, infer K> ? Supply<V, [K] extends [never] ? void : K> : never
// Two resources under one name need a supply that serves both.
type Both<U> = (U extends unknown ? (supply: U) => void : never) extends (supply: infer All) => void
  ? All
  : never
export type LoanOptions<T, Name extends string = Loans<T>> = [Name] extends [never]
  ? { readonly resources?: { readonly [name: string]: never } }
  : {
      readonly resources: {
        readonly [N in Name]: SupplyOf<Extract<NeedIn<CellValues<T>>, { readonly name: N }>> &
          Both<SupplyOf<Extract<NeedIn<CellValues<T>>, { readonly name: N }>>>
      }
    }

/** The calls that a step to one of the states starts, with their inputs. */
type StartsOf<B, F> = B extends {
  readonly to: infer K extends string | null
  readonly map: (...args: never[]) => infer D
}
  ? D extends { readonly calls: infer C; readonly outputs: readonly never[] }
    ? { readonly at: K extends null ? F : K; readonly calls: C }
    : never
  : never
type StartFault<T, X> = X extends { readonly at: infer K extends keyof T; readonly calls: infer C }
  ? {
      [N in keyof C & string]: N extends keyof T[K]
        ? T[K][N] extends Call<never, infer I, unknown>
          ? Fits<N, C[N], unknown extends I ? undefined : I> extends true
            ? never
            : `'${N}' in '${K & string}' takes another input. Start it with { ${N}: input }`
          : `'${N}' in '${K & string}' is not a call. A step can only start a call`
        : `'${K & string}' has no call named '${N}'`
    }[keyof C & string]
  : never
type RowFault<T, F extends keyof T> = StartFault<
  T,
  StartsOf<Branches<T[F][keyof T[F] & string], true>, F>
>
type StartFaults<T> = { [F in keyof T]: RowFault<T, F> }[keyof T]
/** Reject a step that starts a call its destination does not have. */
export type CheckStarts<T> = [StartsOf<Branches<CellValues<T>, true>, never>] extends [never]
  ? unknown
  : [StartFaults<T>] extends [never]
    ? unknown
    : {
        readonly [F in keyof T as [RowFault<T, F>] extends [never] ? never : F]: Say<RowFault<T, F>>
      }

export const loan = Symbol()

/** Distinguish a resource from an ordinary watch spec, including an empty one. */
export function isResource(value: unknown): value is Resource<string, unknown, unknown> {
  return typeof value === "object" && value !== null && loan in value
}
