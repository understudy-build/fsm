import { invalid, type CheckNames, type Problem, type Status } from "./model.js"

type Handler = (...args: never[]) => unknown
type Returns<A> = ReturnType<Extract<A[keyof A], Handler>>

// Callback parameters come from the receiver. They never widen its variants.
type Choices<V> = {
  [K in keyof V]?: K extends "otherwise" ? Handler : (value: NoInfer<V[K]>) => unknown
} & { otherwise?: Handler }

type Cases<T extends Status> = { [V in T as V["status"]]: V }
type Otherwise<T, D extends string, K extends string> = {
  otherwise: (rest: Exclude<T, Record<D, Exclude<K, "otherwise">>>) => unknown
}
// An incomplete match prints the handler parameters. List the sends there so
// the diagnostic doesn't expand the machine that supplied them.
type Listed<V> = {
  [K in keyof V]: {
    [P in keyof V[K]]: P extends "send"
      ? V[K][P] extends infer M
        ? { [J in keyof M]: M[J] }
        : never
      : V[K][P]
  }
}
// Infer the written keys before checking callback bodies. The fallback handles
// every omitted variant, including a real state named "otherwise".
type Match<T extends Record<D, string>, V, D extends string, K extends string, A> = [A] extends [
  never,
]
  ? "otherwise" extends K
    ? Choices<V> & Otherwise<T, D, K>
    : [T[D]] extends [K]
      ? Choices<V>
      : Choices<D extends "state" ? Listed<V> : V>
  : Record<K, object> &
      CheckNames<A & Record<K, object>, D, (keyof V & string) | "otherwise"> &
      ("otherwise" extends K
        ? A & Otherwise<T, D, K>
        : [T[D]] extends [K]
          ? A
          : Problem<`Handle ${D} '${Exclude<T[D], K>}' or add 'otherwise'`>)

/** Match a live send or a task outcome by status. */
export interface Matched {
  match<T extends Status, K extends string, const A extends Choices<Cases<T>> = never>(
    this: T,
    arms: Match<T, Cases<T>, "status", K, A>,
  ): Returns<A>
}

/** Match the current view by state. The otherwise handler receives every omitted state. */
export interface StateMatch<V> {
  match<T extends { state: string }, K extends string, const A extends Choices<V> = never>(
    this: T,
    arms: Match<T, V, "state", K, A>,
  ): Returns<A>
}

type Handlers = Record<string, (value: unknown) => unknown>
// Sends may have both a status and a state. Views only have a state.
export function match(
  this: Status | { readonly state: string; readonly status?: never },
  arms: Handlers,
) {
  const key = this.status ?? this.state
  const arm = Object.hasOwn(arms, key)
    ? arms[key]
    : Object.hasOwn(arms, "otherwise") && arms.otherwise
  if (!arm) invalid(`Missing handler for "${key}"`)
  return arm(this)
}
