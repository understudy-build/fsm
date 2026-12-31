"use client"

import { useInsertionEffect, useMemo, useSyncExternalStore } from "react"

import type { Key } from "./actor.js"
import {
  own,
  projection,
  type ActorArgs,
  type Viewed,
  type Checked,
  type Omitted,
  type MachineView,
  type OwnOptions,
} from "./binding.js"
import { callbacks } from "./follow.js"
import type { Machine } from "./machine.js"
import type { Event, Readable, Snapshot } from "./model.js"
import { observe } from "./observe.js"
import type { RuntimeModel } from "./transition.js"

/** Follow an existing actor. The caller retains ownership. */
export function useActor<V>(app: Viewed<V>): V
export function useActor<S extends Snapshot, A>(app: Readable<S>, select: (state: S) => A): A
export function useActor<V, S extends Snapshot, A>(...args: ActorArgs<V, S, A>) {
  // Scope the cache to this render's selector. A new closure can capture new props
  // even when the actor hasn't changed, and a suspended render must not publish it.
  const source = useMemo(() => {
    if (args.length === 1) return observe(args[0])
    const [app, select] = args
    const project = projection(select)
    return { subscribe: app.subscribe, get: () => project(app.get()) }
    // `args` is a new array on every render, but the actor and the selector in it are not.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [args[0], args[1]])
  return useSyncExternalStore<V | A>(source.subscribe, source.get, source.get)
}

/** Own a machine until unmount or a change of model or key. */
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
  options: Checked<C, S, T, O, OwnOptions<S, E, O, T> & { readonly key?: Key }, "key" | "persist">,
): MachineView<S, Exclude<E, { type: P }>, T>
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
  ...options: Omitted<A, T, O, OwnOptions<S, E, O, T> & { readonly key?: Key }>
): MachineView<S, Exclude<E, { type: P }>, T>
export function useMachine<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options?: OwnOptions<S, E, O, T> & { readonly key?: Key },
): MachineView<S, Exclude<E, { type: P }>, T> {
  const owner = useMemo(() => {
    let current = options
    const source = own<S, E, O, R, T, I, P>(
      model,
      callbacks(model as unknown as RuntimeModel, () => current) as OwnOptions<S, E, O, T>,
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
    // Later options reach the owner through `publish`. Only another key replaces it.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [model, options?.key, options?.persist?.key])

  // Publish committed callbacks here. Run user cleanup only on passive unsubscribe.
  useInsertionEffect(() => owner.publish(options))
  return useSyncExternalStore(owner.subscribe, owner.get, owner.get)
}
