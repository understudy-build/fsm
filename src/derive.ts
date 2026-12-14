import type { Entries, Unwrap } from "./author.js"
import type { RowsOf } from "./child.js"
import type { Entry, Domain } from "./hierarchy.js"
import type { StateOf, Untagged, Variant, EventOf } from "./model.js"
import type { TasksOf, Work } from "./work.js"
import type { Manual } from "./activity.js"

type Groups<M> = M extends { readonly groups: infer G } ? G : {}
export type PathOf<M> = StateOf<M>["_tag"] | (keyof Groups<M> & string)
export type LeavesOf<M, K> = K extends keyof Groups<M>
  ? Extract<StateOf<M>["_tag"], `${K & string}.${string}`>
  : K & string
type Initial<M, K> = K extends keyof Groups<M> ? Entry<Groups<M>[K]> & string : K & string
type Fields<S> = S extends { readonly _tag: string }
  ? keyof S extends "_tag"
    ? void
    : Unwrap<Untagged<S>>
  : never

/** Stored fields of a leaf or group, after validation. */
export type DataOf<M, K extends PathOf<M>> = Fields<Variant<Domain<M>, LeavesOf<M, K>>>
/** Entry fields, before schema transforms. A group uses its initial leaf. */
export type InputOf<M, K extends PathOf<M>> = Fields<
  Variant<Entries<RowsOf<M>, Domain<M>>, Initial<M, K>>
>
export type TaskOf<M, N extends keyof TasksOf<M>> = TasksOf<M>[N]
/** A worker spanning a leaf, group or union of leaves. */
export type WatchOf<M, K extends PathOf<M>> = Work<
  Variant<StateOf<M>, LeavesOf<M, K>>,
  Manual<EventOf<M>, RowsOf<M>>
>
