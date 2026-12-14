import { createMemo, createSignal, onSettled, type Accessor } from "solid-js"
import type { Key, Options } from "./actor.js"
import {
  connect,
  observe,
  own,
  type Source,
  type ActorArgs,
  type ActorSource,
  type MachineArgs,
  type Installed,
  type MachineView,
  type PublicView,
} from "./binding.js"
import type { Machine } from "./machine.js"
import type { Readable, Tagged } from "./model.js"
import type { Groups } from "./work.js"

/** Follow an existing actor. The caller retains ownership. */
export function useActor<S extends Tagged, E extends Tagged, T, O extends Tagged, R>(
  app: ActorSource<S, E, T, O, R>,
): Accessor<PublicView<S, E, T>>
export function useActor<S extends Tagged, A>(app: Readable<S>, select: (state: S) => A): Accessor<A>
export function useActor<S extends Tagged, E extends Tagged, T, O extends Tagged, R, A>(
  ...args: ActorArgs<S, E, T, O, R, A>
) {
  if (args.length === 1) return mounted(observe(args[0]))
  const [app, select] = args
  const state = mounted(app)
  return createMemo(() => select(state()))
}

function mounted<V>(source: Source<V>): Accessor<V> {
  const [current, set] = createSignal<V>(source.get)
  onSettled(() => connect(source, (value) => set(() => value)))
  return current
}

/** Create one actor per component. Disposal stops all its work. */
export function useMachine<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
  const G extends Groups<S> = [],
  const K extends Key = Key,
  const C extends object = {},
>(
  model: Machine<S, E, O, R, T, I, P>,
  ...[options]: MachineArgs<O, T, Installed<Options<S, E, O, R, T, G, K>, C>>
): Accessor<MachineView<S, Exclude<E, { _tag: P }>, T, C>> {
  return mounted(own<S, E, O, R, T, I, P, G, K, C>(model, options))
}
