import { createMemo, createSignal, onSettled, type Accessor } from "solid-js"

import {
  connect,
  own,
  type ActorArgs,
  type Viewed,
  type Checked,
  type Omitted,
  type MachineView,
  type OwnOptions,
} from "./binding.js"
import type { Machine } from "./machine.js"
import type { Event, Readable, Snapshot } from "./model.js"
import { observe, type Source } from "./observe.js"

/** Follow an existing actor. The caller retains ownership. */
export function useActor<V>(app: Viewed<V>): Accessor<V>
export function useActor<S extends Snapshot, A>(
  app: Readable<S>,
  select: (state: S) => A,
): Accessor<A>
export function useActor<V, S extends Snapshot, A>(...args: ActorArgs<V, S, A>) {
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
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  I,
  P extends E["type"],
  const C extends object = never,
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: Checked<C, S, T, O, OwnOptions<S, E, O, T>, "persist">,
): Accessor<MachineView<S, Exclude<E, { type: P }>, T>>
export function useMachine<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  I,
  P extends E["type"],
  A extends readonly unknown[],
>(
  model: Machine<S, E, O, R, T, I, P>,
  ...options: Omitted<A, T, O, OwnOptions<S, E, O, T>>
): Accessor<MachineView<S, Exclude<E, { type: P }>, T>>
export function useMachine<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options?: OwnOptions<S, E, O, T>,
): Accessor<MachineView<S, Exclude<E, { type: P }>, T>> {
  return mounted(own<S, E, O, R, T, I, P>(model, options))
}
