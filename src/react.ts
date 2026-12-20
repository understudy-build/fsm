"use client"

import { useInsertionEffect, useMemo, useSyncExternalStore } from "react"
import type { Key } from "./actor.js"
import {
  observe,
  own,
  projection,
  type ActorArgs,
  type ActorSource,
  type CheckOptions,
  type RequiredBindings,
  type MachineView,
  type OwnOptions,
  type PublicView,
} from "./binding.js"
import type { Machine } from "./machine.js"
import type { Readable, Tagged } from "./model.js"
import { callbacks } from "./follow.js"

/** Follow an existing actor. The caller retains ownership. */
export function useActor<S extends Tagged, E extends Tagged, T, O extends Tagged, R>(
  app: ActorSource<S, E, T, O, R>,
): PublicView<S, E, T>
export function useActor<S extends Tagged, A>(app: Readable<S>, select: (state: S) => A): A
export function useActor<S extends Tagged, E extends Tagged, T, O extends Tagged, R, A>(
  ...args: ActorArgs<S, E, T, O, R, A>
) {
  const [app, select] = args
  // Scope the cache to this render's selector. A new closure can capture new props
  // even when the actor hasn't changed, and a suspended render must not publish it.
  const source = useMemo(() => {
    if (args.length === 1) return observe(args[0])
    const project = projection(args[1])
    return { subscribe: app.subscribe, get: () => project(app.get()) }
  }, [app, select])
  return useSyncExternalStore<PublicView<S, E, T> | A>(source.subscribe, source.get, source.get)
}

/** Own a machine until unmount or a change of model or key. */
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
  options: OwnOptions<S, E, O, R, T> & { readonly key?: Key } & C &
    NoInfer<CheckOptions<C, T, O, "key" | "persist">>,
): MachineView<S, Exclude<E, { _tag: P }>, T>
export function useMachine<S extends Tagged, E extends Tagged, R, T, I, P extends E["_tag"]>(
  model: Machine<S, E, never, R, T, I, P> &
    ([RequiredBindings<NoInfer<T>>] extends [never] ? unknown : never),
): MachineView<S, Exclude<E, { _tag: P }>, T>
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
  options?: OwnOptions<S, E, O, R, T> & { readonly key?: Key },
): MachineView<S, Exclude<E, { _tag: P }>, T> {
  const owner = useMemo(() => {
    let current = options
    const source = own<S, E, O, R, T, I, P>(
      model,
      callbacks(() => current) as OwnOptions<S, E, O, R, T>,
    )
    let listener: (() => void) | undefined
    let dispose: (() => void) | undefined
    let mounted = false
    function release() {
      if (listener) return
      dispose?.()
      dispose = undefined
    }
    return {
      get: source.get,
      subscribe(notify: () => void) {
        listener = notify
        dispose ??= source.subscribe(() => listener?.())
        return () => {
          listener = undefined
          // Strict Mode can immediately replace this subscription. A real
          // deletion has already cleared the mount and can stop synchronously.
          if (mounted) queueMicrotask(release)
          else release()
        }
      },
      publish(next: typeof options) {
        current = next
        mounted = true
        return () => {
          mounted = false
        }
      },
    }
  }, [model, options?.key, options?.persist?.key])

  // Publish committed callbacks here. Run user cleanup only on passive unsubscribe.
  useInsertionEffect(() => owner.publish(options))
  return useSyncExternalStore(owner.subscribe, owner.get, owner.get)
}
