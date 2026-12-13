"use client"

import { useInsertionEffect, useMemo, useSyncExternalStore } from "react"
import type { Actor, Key, Options } from "./actor.js"
import {
  observe,
  own,
  projection,
  type ActorArgs,
  type MachineArgs,
  type PublicView,
} from "./binding.js"
import type { Machine } from "./machine.js"
import type { Readable, Tagged } from "./model.js"
import type { Groups } from "./work.js"

/** Follow an existing actor. The caller retains ownership. */
export function useActor<S extends Tagged, E extends Tagged, T, O extends Tagged, R>(
  app: Actor<S, E, T, O, R>,
): PublicView<S, E, T>
export function useActor<S extends Tagged, A>(app: Readable<S>, select: (state: S) => A): A
export function useActor<S extends Tagged, E extends Tagged, T, O extends Tagged, R, A>(
  ...args: ActorArgs<S, E, T, O, R, A>
) {
  const [app, select] = args
  // Scope the cache to this render's selector. A new closure can capture new props
  // even when the actor hasn't changed, and a suspended render must not publish it.
  const read = useMemo(() => {
    if (args.length === 1) return observe(args[0]).get
    const project = projection(args[1])
    return () => project(app.get())
  }, [app, select])
  return useSyncExternalStore<PublicView<S, E, T> | A>(app.subscribe, read, read)
}

type Callback = (...args: never[]) => unknown
type Job = Callback | { readonly run: Callback; readonly key?: Callback }

// The set of jobs belongs to this key. Resolve their callbacks at invocation time.
function forward(job: Job, read: () => Job | undefined) {
  const run = (...args: never[]) => {
    const next = read()
    if (!next) throw new TypeError("Changing work requires a new machine key")
    return typeof next === "function" ? next(...args) : next.run(...args)
  }
  if (typeof job === "function") return run
  return {
    ...job,
    run,
    key: (...args: never[]) => {
      const next = read()
      return typeof next === "object" ? next.key?.(...args) : undefined
    },
  }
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
  const G extends Groups<S> = [],
  const K extends Key = Key,
>(
  model: Machine<S, E, O, R, T, I, P>,
  ...[options]: MachineArgs<O, T, Options<S, E, O, R, T, G, K> & { readonly key?: Key }>
): PublicView<S, Exclude<E, { _tag: P }>, T> {
  const owner = useMemo(() => {
    let current = options
    const work = Object.fromEntries(
      Object.entries<Job>(options?.work ?? {}).map(([name, job]) => [
        name,
        forward(job, () => (current?.work as Record<string, Job> | undefined)?.[name]),
      ]),
    )
    const watch = options?.watch?.map((job, i) => forward(job, () => current?.watch?.[i]))
    // Keep the family installed until disposal, even if a later render omits it.
    const family = options?.each
    const each: typeof family = family && {
      keys: (state) => current?.each?.keys(state) ?? [],
      run: (id, scope) => current?.each?.run(id, scope),
    }
    const source = own(model, {
      ...options,
      work,
      watch,
      each,
      get onStep() {
        return current?.onStep
      },
      get onOutput() {
        return current?.onOutput
      },
      get onError() {
        return current?.onError
      },
    } as unknown as Options<S, E, O, R, T, G, K>)
    return {
      source,
      publish(next: typeof options) {
        current = next
      },
    }
  }, [model, options?.key])

  // An abandoned render must never change where a live request sends its result.
  useInsertionEffect(() => owner.publish(options))
  const { get, subscribe } = owner.source
  return useSyncExternalStore(subscribe, get, get)
}
