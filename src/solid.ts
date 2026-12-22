import { createMemo, createSignal, onSettled, type Accessor } from "solid-js"
import {
  connect,
  observe,
  own,
  type Source,
  type ActorArgs,
  type Viewed,
  type CheckOptions,
  type RequiredBindings,
  type MachineView,
  type OwnOptions,
} from "./binding.js"
import type { Machine } from "./machine.js"
import type { Event, Readable, Snapshot } from "./model.js"

/** Follow an existing actor. The caller retains ownership. */
export function useActor<V>(app: Viewed<V>): Accessor<V>
export function useActor<S extends Snapshot, A>(app: Readable<S>, select: (state: S) => A): Accessor<A>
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
  const C extends object = {},
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: OwnOptions<S, E, O, T> & C & NoInfer<CheckOptions<C, T, "persist">>,
): Accessor<MachineView<S, Exclude<E, { type: P }>, T>>
export function useMachine<S extends Snapshot, E extends Event, R, T, I, P extends E["type"]>(
  model: Machine<S, E, never, R, T, I, P> &
    ([RequiredBindings<NoInfer<T>>] extends [never] ? unknown : never),
): Accessor<MachineView<S, Exclude<E, { type: P }>, T>>
export function useMachine<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options?: OwnOptions<S, E, O, T>,
): Accessor<MachineView<S, Exclude<E, { type: P }>, T>> {
  return mounted(own<S, E, O, R, T, I, P>(model, options))
}
