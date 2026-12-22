import type { Entries } from "./author.js"
import type { RowsOf } from "./child.js"
import type { Entry, Domain } from "./hierarchy.js"
import type { StateOf, Variant } from "./model.js"
import type { TasksOf, WatchesOf } from "./work.js"

type Groups<M> = M extends { readonly groups: infer G } ? G : {}
export type PathOf<M> = StateOf<M>["state"] | (keyof Groups<M> & string)
export type LeavesOf<M, K> = K extends keyof Groups<M>
  ? Extract<StateOf<M>["state"], `${K & string}.${string}`>
  : K & string
type Initial<M, K> = K extends keyof Groups<M> ? Entry<Groups<M>[K]> & string : K & string

/** Stored data of a leaf or group, after validation. */
export type DataOf<M, K extends PathOf<M>> = Variant<Domain<M>, LeavesOf<M, K>>["data"]
/** Entry data, before schema transforms. A group uses its initial leaf. */
export type InputOf<M, K extends PathOf<M>> = Variant<
  Entries<RowsOf<M>, Domain<M>>,
  Initial<M, K>
>["data"]
export type TaskOf<M, N extends keyof TasksOf<M>> = TasksOf<M>[N]
/** A watch runner bound to a declared watch in the machine table. */
export type WatchOf<M, N extends keyof WatchesOf<M>> = WatchesOf<M>[N]
