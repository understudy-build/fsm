import { onMount } from "svelte"
import { fromStore, writable } from "svelte/store"
import type { Options } from "./actor.js"
import {
  connect,
  observe,
  own,
  projection,
  type Source,
  type ActorArgs,
  type ActorSource,
  type CheckOptions,
  type RequiredBindings,
  type MachineView,
  type PublicView,
} from "./binding.js"
import type { Machine } from "./machine.js"
import type { Readable, Tagged } from "./model.js"

/** Follow an existing actor. The caller retains ownership. */
export function useActor<S extends Tagged, E extends Tagged, T, O extends Tagged, R>(
  app: ActorSource<S, E, T, O, R>,
): { readonly current: PublicView<S, E, T> }
export function useActor<S extends Tagged, A>(
  app: Readable<S>,
  select: (state: S) => A,
): { readonly current: A }
export function useActor<S extends Tagged, E extends Tagged, T, O extends Tagged, R, A>(
  ...args: ActorArgs<S, E, T, O, R, A>
) {
  if (args.length === 1) return mounted(observe(args[0]))
  const [app, select] = args
  const state = mounted(app)
  const read = projection(select)
  return {
    get current() {
      return read(state.current)
    },
  }
}

function mounted<V>(source: Source<V>) {
  // A conditional template may stop reading .current while the component still owns work.
  const current = writable(source.get())
  onMount(() => connect(source, current.set))
  return fromStore({ subscribe: current.subscribe })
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
  const C extends object = {},
>(
  model: Machine<S, E, O, R, T, I, P>,
  options: Options<S, E, O, R, T> & C & NoInfer<CheckOptions<C, T, O>>,
): { readonly current: MachineView<S, Exclude<E, { _tag: P }>, T> }
export function useMachine<S extends Tagged, E extends Tagged, R, T, I, P extends E["_tag"]>(
  model: Machine<S, E, never, R, T, I, P> &
    ([RequiredBindings<NoInfer<T>>] extends [never] ? unknown : never),
): { readonly current: MachineView<S, Exclude<E, { _tag: P }>, T> }
export function useMachine<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
>(
  model: Machine<S, E, O, R, T, I, P>,
  options?: Options<S, E, O, R, T>,
): { readonly current: MachineView<S, Exclude<E, { _tag: P }>, T> } {
  return mounted(own<S, E, O, R, T, I, P>(model, options))
}
