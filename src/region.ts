import type { Batch, deliver } from "./edge.js"
import type { Result } from "./graph.js"
import type { Snapshot, Path, Event } from "./model.js"
import type { RuntimeModel } from "./transition.js"

export type Member = { readonly name: string; readonly model: RuntimeModel }
export type Data = Readonly<Record<string, Snapshot>>
export type Accepted = Extract<Result, { status: "accepted" }> & Path & Batch<unknown>
/** What one event did to one region. `state` is the snapshot that the machine stores. */
export type Move = { readonly step: Accepted; readonly state: Snapshot; readonly event: Event }
export type Moves = ReadonlyMap<string, Move>
export type Decide = (data: Data, payload: unknown) => Exclude<Result, Accepted> | Decided
export type Decided = {
  readonly status: "accepted"
  readonly moves: Moves
  readonly outputs: readonly unknown[]
  readonly send: Batch<unknown>[typeof deliver]
}
/** A state that runs regions, and the decision behind each event that they handle. */
export type Site = {
  readonly members: readonly Member[]
  readonly events: Record<string, Decide>
  readonly fill: (seeds: unknown, previous?: Data) => Data
}
