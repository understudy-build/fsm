"use client"

import { useInsertionEffect, useMemo, useSyncExternalStore } from "react"
import type { Key, Options } from "./actor.js"
import {
  observe,
  own,
  projection,
  type ActorArgs,
  type ActorSource,
  type MachineArgs,
  type Installed,
  type MachineView,
  type PublicView,
} from "./binding.js"
import type { Machine } from "./machine.js"
import type { Readable, Tagged } from "./model.js"
import { configure, type Setup, type Keyed, type Groups } from "./work.js"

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
  const read = useMemo(() => {
    if (args.length === 1) return observe(args[0]).get
    const project = projection(args[1])
    return () => project(app.get())
  }, [app, select])
  return useSyncExternalStore<PublicView<S, E, T> | A>(app.subscribe, read, read)
}

type Callback = (...args: never[]) => unknown
type Run = Callback & {
  readonly as?: string
  readonly [configure]?: { settings?: Settings; bind: (settings: Settings) => Callback }
}
type Job = Run | { readonly run: Run; readonly key?: Callback }
type Settings = {
  readonly children?: Record<string, Settings> | undefined
  readonly initial?: unknown
  readonly tasks?: Record<string, Callback>
  readonly work?: Setup<Partial<Record<string, Job>>>
  readonly watch?: Setup<readonly Job[], "across">
  readonly each?: Keyed<{ readonly keys: Callback; readonly run: Run }>
  readonly onStep?: unknown
  readonly onOutput?: unknown
  readonly onError?: unknown
  readonly done?: unknown
}

function runner(job?: Job) {
  if (!job) throw new TypeError("Changing work requires a new machine key")
  return typeof job === "function" ? job : job.run
}

// Install each job once per key. A child has its own jobs, which follow the same rule.
function forward(job: Job, read: () => Job | undefined): Job {
  const first = runner(job)
  const slot = first[configure]
  const run = slot
    ? Object.assign(slot.bind(callbacks(() => runner(read())[configure]?.settings)), { as: first.as })
    : (...args: never[]) => runner(read())(...args)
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

function callbacks(read: () => Settings | undefined): Settings {
  const options = read()
  const work = Object.fromEntries(
    Object.entries(options?.work?.spec ?? {}).map(([name, job]) => [
      name,
      forward(job!, () => read()?.work?.spec[name]),
    ]),
  )
  const watch = options?.watch?.spec.map((job, i) => forward(job, () => read()?.watch?.spec[i]))
  const family = options?.each?.spec
  const each = family && {
    keys: (...args: never[]) => read()?.each?.spec.keys(...args) ?? [],
    run: runner(forward(family.run, () => read()?.each?.spec.run)),
  }
  return {
    ...options,
    ...(options?.work && { work: { ...options.work, spec: work } }),
    children:
      options?.children &&
      Object.fromEntries(
        Object.keys(options.children).map((name) => [name, callbacks(() => read()?.children?.[name])]),
      ),
    tasks: Object.fromEntries(
      Object.entries(options?.tasks ?? {}).map(([name, job]) => [
        name,
        forward(job, () => read()?.tasks?.[name]) as Callback,
      ]),
    ),
    ...(options?.watch && watch && { watch: { ...options.watch, spec: watch } }),
    ...(options?.each && each && { each: { ...options.each, spec: each } }),
    get initial() {
      return read()?.initial
    },
    get onStep() {
      return read()?.onStep
    },
    get onOutput() {
      return read()?.onOutput
    },
    get onError() {
      return read()?.onError
    },
    get done() {
      return read()?.done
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
  const C extends object = {},
>(
  model: Machine<S, E, O, R, T, I, P>,
  ...[options]: MachineArgs<O, T, Installed<Options<S, E, O, R, T, G, K> & { readonly key?: Key }, C>>
): MachineView<S, Exclude<E, { _tag: P }>, T, C> {
  const owner = useMemo(() => {
    let current = options
    const source = own(model, callbacks(() => current) as Options<S, E, O, R, T, G, K>)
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
