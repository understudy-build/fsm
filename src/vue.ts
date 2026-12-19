import {
  computed,
  getCurrentInstance,
  getCurrentScope,
  onMounted,
  onScopeDispose,
  shallowRef,
  type ComputedRef,
} from "vue"
import type { Options } from "./actor.js"
import {
  connect,
  observe,
  own,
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
): ComputedRef<PublicView<S, E, T>>
export function useActor<S extends Tagged, A>(app: Readable<S>, select: (state: S) => A): ComputedRef<A>
export function useActor<S extends Tagged, E extends Tagged, T, O extends Tagged, R, A>(
  ...args: ActorArgs<S, E, T, O, R, A>
) {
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
  // Standalone scopes have no mount phase. Component setup must stay cold during SSR.
  if (!getCurrentInstance() && getCurrentScope()) start()
  else onMounted(start)
  return computed(() => current.value)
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
): ComputedRef<MachineView<S, Exclude<E, { _tag: P }>, T>>
export function useMachine<S extends Tagged, E extends Tagged, R, T, I, P extends E["_tag"]>(
  model: Machine<S, E, never, R, T, I, P> &
    ([RequiredBindings<NoInfer<T>>] extends [never] ? unknown : never),
): ComputedRef<MachineView<S, Exclude<E, { _tag: P }>, T>>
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
): ComputedRef<MachineView<S, Exclude<E, { _tag: P }>, T>> {
  return mounted(own<S, E, O, R, T, I, P>(model, options))
}
