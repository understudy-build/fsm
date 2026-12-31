import type { GroupCheck, Prefixes } from "./hierarchy.js"

type View = {
  readonly state: string
  is(target: string | GroupCheck<string>): boolean
}

type Target<K extends string> = K | Prefixes<K> | GroupCheck<K>
type States<T extends Target<string>> = T extends string
  ? T | `${T}.${string}`
  : T extends GroupCheck<string>
    ? T["names"][number]
    : never

/** Return the same view if it matches the state, prefix or group. Missing views stay undefined. */
export function select<V extends View, T extends Target<V["state"]>>(
  view: V | undefined,
  target: T,
): Extract<V, { state: States<T> }> | undefined
export function select(view: View | undefined, target: Target<string>) {
  return view?.is(target) ? view : undefined
}
