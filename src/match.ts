import type { Label } from "./activity.js"
import type { Case, Discriminant } from "./model.js"
import { skip } from "./skip.js"
import type { Route } from "./to.js"

type Handler = (value: never) => unknown
type Tagged = { readonly kind: string }
type Finite<V extends Tagged> = V & ({} extends Record<V["kind"], 1> ? never : unknown)
type Cases<S, V extends Tagged> = {
  [K in V["kind"]]: string | Route<S, Case<V, "kind", K>, string | null, unknown>
}
type Exact<A, K extends string> = A & Record<Exclude<keyof A, K>, never>
type Handlers<V, B> = {
  readonly [K in Label<V, B>]: (value: Case<V, B, K>) => unknown
}
type Named<V, A> = { readonly by: Discriminant<V>; readonly match: A } & {
  [By in Discriminant<V>]: {
    readonly by: By
    readonly match: Handlers<V, By> & Record<Exclude<keyof A, Label<V, By>>, never>
  }
}[Discriminant<V>]

type Arm<S, E, C> = C extends string
  ? Route<S, E, C, undefined>
  : C extends Route<never, never, infer K, infer D>
    ? Route<S, E, K, D>
    : never
type Routes<S, E, A, B = Arm<S, E, A[keyof A]>> = readonly [...B[], B]

/** Decide once per event. Each route receives only its own variant of the decision. */
export function match<S, E, const V extends Tagged, const A extends Cases<S, V>>(
  decide: (data: S, payload: E) => Finite<V>,
  cases: Exact<A, V["kind"]>,
): Routes<S, E, A>
/** Handle a value immediately. Match on `kind` by default, or name another field with `by`. */
export function match<const V extends Tagged, const A extends Handlers<V, "kind">>(
  value: Finite<V>,
  cases: Exact<A, V["kind"]>,
): ReturnType<Extract<A[keyof A], Handler>>
export function match<V extends object, const A extends object>(
  value: V,
  cases: Named<V, A>,
): ReturnType<Extract<A[keyof A], Handler>>
export function match(subject: object, cases: Record<string, unknown>): unknown {
  // A tagged value can itself be callable. A decision's cases are routes, never handlers.
  if (
    typeof subject !== "function" ||
    ("kind" in subject && typeof cases[subject.kind as string] === "function")
  ) {
    const named = typeof cases.by === "string"
    const by = named ? (cases.by as string) : "kind"
    const handlers = (named ? cases.match : cases) as Record<string, (value: object) => unknown>
    const label = (subject as Record<string, string>)[by]!
    if (!Object.hasOwn(handlers, label)) throw new TypeError(`Missing handler for "${label}"`)
    return handlers[label]!(subject)
  }
  // Mappers survive nesting and private task replies, so they share the decision among themselves. It
  // lasts until an arm takes it or the last one passes, and answers only for the same step.
  const decide = subject as unknown as (data: unknown, payload: unknown) => Tagged
  let decided:
    | { readonly data: unknown; readonly payload: unknown; readonly result: Tagged }
    | undefined
  return Object.entries(cases).map(([label, arm], index, { length }) => {
    const route =
      typeof arm === "string"
        ? { to: arm, map: undefined }
        : (arm as Route<unknown, unknown, string | null, unknown>)
    return {
      to: route.to,
      map(data: unknown, payload: unknown) {
        const known =
          index && decided && Object.is(decided.data, data) && Object.is(decided.payload, payload)
            ? decided
            : { data, payload, result: decide(data, payload) }
        const last = index === length - 1
        decided = undefined
        const value = known.result.kind === label ? route.map?.(data, known.result) : skip
        // The mapper can take another step of this machine, which leaves its own decision behind.
        decided = value === skip && !last ? known : undefined
        return value
      },
    }
  })
}

export type { Matched } from "./matching.js"
