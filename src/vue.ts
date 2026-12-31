import {
  computed,
  getCurrentInstance,
  getCurrentScope,
  onMounted,
  onScopeDispose,
  shallowRef,
  type ComputedRef,
} from "vue"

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
export function useActor<V>(app: Viewed<V>): ComputedRef<V>
export function useActor<S extends Snapshot, A>(
  app: Readable<S>,
  select: (state: S) => A,
): ComputedRef<A>
export function useActor<V, S extends Snapshot, A>(...args: ActorArgs<V, S, A>) {
  if (args.length === 1) return mounted(observe(args[0]))
  const [app, select] = args
  const state = mounted(app)
  return computed(() => select(state.value))
}

function mounted<V>(source: Source<V>): ComputedRef<V> {
  const current = shallowRef(source.get())
  function start() {
    onScopeDispose(
      connect(source, (value) => {
        current.value = value
      }),
    )
  }
  const scope = getCurrentScope()
  // Standalone scopes have no mount phase. Component setup must stay cold during SSR.
  if (!getCurrentInstance() && scope) start()
  // A composable can run in a scope that outlives the component, or that stops before it mounts.
  else onMounted(() => scope?.active && scope.run(start))
  return computed(() => current.value)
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
): ComputedRef<MachineView<S, Exclude<E, { type: P }>, T>>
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
): ComputedRef<MachineView<S, Exclude<E, { type: P }>, T>>
export function useMachine<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options?: OwnOptions<S, E, O, T>,
): ComputedRef<MachineView<S, Exclude<E, { type: P }>, T>> {
  return mounted(own<S, E, O, R, T, I, P>(model, options))
}
