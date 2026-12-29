import type { ActorOf, Observable } from "./actor.js"
import { watchActor } from "./autosave.js"
import type { PersistBinding } from "./binding.js"
import type { RowsOf } from "./child.js"
import { treeCodec, type Codec, type Restored, type Saved } from "./codec.js"
import type { Snapshot, StateOf } from "./model.js"
import type { Tree } from "./nodes.js"
import type { TreeOf } from "./position.js"
import type { Position } from "./tree.js"

export type StorageError = { readonly status: "storageError"; readonly cause: unknown }
export type Missing = { readonly status: "missing" }
export type Loaded<S> = Restored<S> | Missing | StorageError
export type Stored = Saved | StorageError
export type Removed = { readonly status: "ok" } | StorageError
/** A binding found an entry that it cannot read, and saves nothing until the entry is removed. */
export type Unreadable = {
  readonly status: "unreadable"
  readonly key: string
  readonly loaded: Exclude<Loaded<never>, Missing | { readonly status: "ok" }>
}
export type PersistFailure = Exclude<Stored, { readonly status: "ok" }> | Unreadable

export interface SyncStorage {
  readonly getItem: (key: string) => string | null
  readonly setItem: (key: string, value: string) => void
  readonly removeItem?: (key: string) => void
}

export interface AsyncStorage {
  readonly getItem: (key: string) => Promise<string | null> | string | null
  readonly setItem: (key: string, value: string) => Promise<void> | void
  readonly removeItem?: (key: string) => Promise<void> | void
}

export interface PersisterOptions {
  readonly onError?: ((error: PersistFailure) => void) | undefined
}

export interface AsyncPersisterOptions extends PersisterOptions {
  /** Minimum milliseconds between writes when attached to an actor. Defaults to 0. */
  readonly throttleMs?: number | undefined
}

export interface SyncPersister<Target, S, App, State extends Snapshot = Snapshot, Rows = any> {
  readonly load: (key: string) => Loaded<S>
  readonly save: (key: string, target: Target) => Stored
  readonly remove: (key: string) => Removed
  readonly attach: (app: App, key: string) => () => void
  readonly bind: (key: string) => PersistBinding<State, Rows>
}

export interface AsyncBinding {
  readonly flush: () => Promise<void>
  readonly stop: () => void
}

export interface AsyncPersister<Target, S, App, State extends Snapshot = Snapshot, Rows = any> {
  readonly load: (key: string) => Promise<Loaded<S>>
  readonly save: (key: string, target: Target) => Promise<Stored>
  readonly remove: (key: string) => Promise<Removed>
  readonly attach: (app: App, key: string) => AsyncBinding
  readonly bind: (key: string) => PersistBinding<State, Rows>
}

/** Bind a synchronous key-value store (such as localStorage) to a snapshot or tree codec. */
export function persister<M>(
  storage: SyncStorage,
  codec: Tree<M>,
  options?: PersisterOptions,
): SyncPersister<
  ActorOf<M> | TreeOf<M>,
  Position<StateOf<M>, RowsOf<M>>,
  ActorOf<M>,
  StateOf<M>,
  RowsOf<M>
>
export function persister<S extends Snapshot>(
  storage: SyncStorage,
  codec: Codec<S>,
  options?: PersisterOptions,
): SyncPersister<S, S, Observable<S>, S>
export function persister(
  storage: SyncStorage,
  codec: Codec<any> | Tree<any>,
  options?: PersisterOptions,
): SyncPersister<any, any, any, any, any> {
  const isTree = Boolean((codec as unknown as Record<PropertyKey, unknown>)[treeCodec])
  const report = reporter(options)
  function read(
    key: string,
  ): { readonly status: "ok"; readonly raw: string } | Missing | StorageError {
    try {
      const raw = storage.getItem(key)
      return raw === null || raw === undefined ? { status: "missing" } : { status: "ok", raw }
    } catch (cause) {
      return { status: "storageError", cause }
    }
  }
  function load(key: string): Loaded<unknown> {
    const entry = read(key)
    return entry.status === "ok" ? codec.restore(entry.raw) : entry
  }
  function save(key: string, target: unknown): Stored {
    const saved = (codec.save as (value: unknown) => Saved)(target)
    if (saved.status !== "ok") return saved
    try {
      storage.setItem(key, saved.value)
      return saved
    } catch (cause) {
      return { status: "storageError", cause }
    }
  }
  function follow(
    app: Observable<Snapshot>,
    { moved, write }: { moved: boolean; write: (target: unknown) => Stored | Unreadable },
  ) {
    return watchActor(app, {
      isTree,
      moved,
      onCommit(target) {
        const result = write(target)
        if (result.status !== "ok") report(result)
      },
    })
  }
  return {
    load,
    save,
    remove(key) {
      try {
        remover(storage)(key)
        return { status: "ok" }
      } catch (cause) {
        return { status: "storageError", cause }
      }
    },
    attach: (app, key) => follow(app, { moved: true, write: (target) => save(key, target) }),
    bind(key) {
      return {
        key,
        load() {
          const loaded = load(key)
          if (loaded.status === "missing") return undefined
          if (loaded.status === "ok")
            return isTree
              ? { restore: loaded.value as Position<Snapshot, unknown> }
              : { initial: loaded.value as Snapshot }
          let unreadable: Unreadable | undefined = { status: "unreadable", key, loaded }
          return {
            attach: (app, { moved }) =>
              follow(app, {
                // An entry that stays unsaved is news even before the state changes.
                moved: moved || !!unreadable,
                write(target) {
                  // The component started without this entry, so even one that reads now is not its own.
                  if (unreadable && read(key).status !== "missing") return unreadable
                  unreadable = undefined
                  return save(key, target)
                },
              }),
          }
        },
        attach: (app, { moved }) => follow(app, { moved, write: (target) => save(key, target) }),
      }
    },
  }
}

/** Bind an asynchronous key-value store (such as IndexedDB or AsyncStorage) to a snapshot or tree codec. */
export function asyncPersister<M>(
  storage: AsyncStorage,
  codec: Tree<M>,
  options?: AsyncPersisterOptions,
): AsyncPersister<
  ActorOf<M> | TreeOf<M>,
  Position<StateOf<M>, RowsOf<M>>,
  ActorOf<M>,
  StateOf<M>,
  RowsOf<M>
>
export function asyncPersister<S extends Snapshot>(
  storage: AsyncStorage,
  codec: Codec<S>,
  options?: AsyncPersisterOptions,
): AsyncPersister<S, S, Observable<S>, S>
export function asyncPersister(
  storage: AsyncStorage,
  codec: Codec<any> | Tree<any>,
  options?: AsyncPersisterOptions,
): AsyncPersister<any, any, any, any, any> {
  const throttleMs = options?.throttleMs ?? 0
  if (typeof throttleMs !== "number" || !Number.isFinite(throttleMs) || throttleMs < 0)
    throw new RangeError("throttleMs must be a finite non-negative number")
  const isTree = Boolean((codec as unknown as Record<PropertyKey, unknown>)[treeCodec])
  const report = reporter(options)
  const lanes = new Map<string, ReturnType<typeof lane>>()
  // Bindings, saves and removals of one key share a lane, so that none can land on a later one.
  function laneOf(key: string) {
    let found = lanes.get(key)
    if (!found) lanes.set(key, (found = lane({ throttleMs, idle: () => lanes.delete(key) })))
    return found
  }
  function follow(
    app: Observable<Snapshot>,
    { key, moved }: { key: string; moved: boolean },
  ): AsyncBinding {
    return {
      flush: () => laneOf(key).flush(),
      stop: watchActor(app, {
        isTree,
        moved,
        onCommit(target) {
          const saved = (codec.save as (value: unknown) => Saved)(target)
          if (saved.status !== "ok") return report(saved)
          laneOf(key).push(async () => {
            try {
              await storage.setItem(key, saved.value)
            } catch (cause) {
              report({ status: "storageError", cause })
            }
          })
        },
      }),
    }
  }
  return {
    async load(key) {
      let raw: string | null
      try {
        raw = await storage.getItem(key)
      } catch (cause) {
        return { status: "storageError", cause }
      }
      if (raw === null || raw === undefined) return { status: "missing" }
      return codec.restore(raw)
    },
    async save(key, target) {
      const saved = (codec.save as (value: unknown) => Saved)(target)
      if (saved.status !== "ok") return saved
      return laneOf(key).run(async () => {
        try {
          await storage.setItem(key, saved.value)
          return saved
        } catch (cause) {
          return { status: "storageError", cause }
        }
      })
    },
    async remove(key) {
      // The change that waits in the lane would give way to a removal that cannot happen.
      let removeItem: (key: string) => Promise<void> | void
      try {
        removeItem = remover(storage)
      } catch (cause) {
        return { status: "storageError", cause }
      }
      return laneOf(key).run(async () => {
        try {
          await removeItem(key)
          return { status: "ok" }
        } catch (cause) {
          return { status: "storageError", cause }
        }
      })
    },
    attach: (app, key) => follow(app, { key, moved: true }),
    bind(key) {
      return {
        key,
        attach(app, { moved }) {
          const binding = follow(app, { key, moved })
          return () => {
            void binding.flush()
            binding.stop()
          }
        },
      }
    },
  }
}

/** Throws when the storage has no `removeItem`, or denies access to it. */
function remover<R>(storage: { readonly removeItem?: (key: string) => R }) {
  const { removeItem } = storage
  if (!removeItem) throw new TypeError("This storage has no removeItem")
  return (key: string) => removeItem.call(storage, key)
}

/** A handler that throws must not cut short the commit or the write that it hears about. */
function reporter(options: PersisterOptions | undefined) {
  return (failure: PersistFailure) => {
    try {
      options?.onError?.(failure)
    } catch (cause) {
      queueMicrotask(() => {
        throw cause
      })
    }
  }
}

type Job<A> = () => Promise<A>
/** The changes to one entry, one at a time. Only the last of the writes that wait goes out. */
function lane({ throttleMs, idle }: { throttleMs: number; idle: () => void }) {
  let next: Job<void> | undefined
  let active: Promise<unknown> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let flushes = 0

  function start<A>(job: Job<A>): Promise<A> {
    clearTimeout(timer)
    timer = undefined
    // An idle lane starts at once, since a page that closes gives no later turn.
    const done = active ? active.then(job, job) : job()
    const current = (active = done.finally(() => {
      if (active !== current) return
      active = undefined
      if (throttleMs > 0 && !flushes) timer = setTimeout(pump, throttleMs)
      else pump()
    }))
    return done
  }
  function pump() {
    timer = undefined
    const job = next
    next = undefined
    if (job) void start(job)
    else idle()
  }
  return {
    /** Write after `throttleMs`, unless a later change comes first. */
    push(job: Job<void>) {
      next = job
      if (!active && !timer) pump()
    },
    /** Change the entry now. It replaces whatever still waits. */
    run<A>(job: Job<A>): Promise<A> {
      next = undefined
      return start(job)
    },
    async flush() {
      flushes++
      try {
        if (!active) {
          clearTimeout(timer)
          pump()
        }
        for (let job = active; job; job = active) await job
      } finally {
        flushes--
      }
    },
  }
}
