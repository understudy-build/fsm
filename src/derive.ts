import type { Entries } from "./author.js"
import type { RowsOf } from "./children.js"
import type { Entry } from "./hierarchy.js"
import type { StateOf, Variant } from "./model.js"
import type { TasksOf, WatchesOf } from "./work.js"

type Groups<M> = M extends { readonly groups: infer G } ? G : {}
export type PathOf<M> = StateOf<M>["state"] | (keyof Groups<M> & string)
export type LeavesOf<M, K> = K extends keyof Groups<M> ? Members<Groups<M>[K]> : K & string
type Members<G> = G extends { readonly names: readonly (infer N extends string)[] } ? N : never
type Initial<M, K> = K extends keyof Groups<M>
  ? [Entry<Groups<M>[K]>] extends [never]
    ? Members<Groups<M>[K]>
    : Entry<Groups<M>[K]> & string
  : K & string

/** Stored data of a leaf or group, after validation. */
export type DataOf<M, K extends PathOf<M>> = Variant<StateOf<M>, LeavesOf<M, K>>["data"]
/** Entry data, before schema transforms. A nested group uses its initial leaf, a flat one any state. */
export type InputOf<M, K extends PathOf<M>> = Variant<
  Entries<RowsOf<M>, StateOf<M>>,
  Initial<M, K>
>["data"]
export type TaskOf<M, N extends keyof TasksOf<M>> = TasksOf<M>[N]
/** A watch runner bound to a declared watch in the machine table. */
export type WatchOf<M, N extends keyof WatchesOf<M>> = WatchesOf<M>[N]
