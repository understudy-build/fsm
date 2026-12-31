import { onMount } from "svelte"
import { fromStore, writable } from "svelte/store"

import {
  connect,
  own,
  projection,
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
export function useActor<V>(app: Viewed<V>): { readonly current: V }
export function useActor<S extends Snapshot, A>(
  app: Readable<S>,
  select: (state: S) => A,
): { readonly current: A }
export function useActor<V, S extends Snapshot, A>(...args: ActorArgs<V, S, A>) {
  if (args.length === 1) return mounted(observe(args[0]))
  const [app, select] = args
  const read = projection(select)
  return mounted({
    get: () => read(app.get()),
    subscribe: (notify) => app.subscribe(notify),
  })
}

function mounted<V>(source: Source<V>) {
  // A conditional template may stop reading .current while the component still owns work.
  let latest = source.get()
  const current = writable(latest)
  onMount(() =>
    connect(source, (value) => {
      // A store reports every object that it receives, even the one that it holds.
      if (!Object.is(value, latest)) current.set((latest = value))
    }),
  )
  return fromStore({ subscribe: current.subscribe })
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
): { readonly current: MachineView<S, Exclude<E, { type: P }>, T> }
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
): { readonly current: MachineView<S, Exclude<E, { type: P }>, T> }
export function useMachine<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options?: OwnOptions<S, E, O, T>,
): { readonly current: MachineView<S, Exclude<E, { type: P }>, T> } {
  return mounted(own<S, E, O, R, T, I, P>(model, options))
}
