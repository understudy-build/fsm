import { startup, type Entry, type Snapshot, trail } from "./model.js"

export function boot(model: { [startup]?: () => Entry<Snapshot> }) {
  return model[startup]?.()[trail]?.path ?? []
}

export type StateKey<S> = (state: S) => string | number | boolean | bigint
export function identity<S extends Snapshot>(state: S, key?: StateKey<S>) {
  return key ? { state: state.state, key: key(state) } : state
}
