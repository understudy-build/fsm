import type { ActorOf } from "./actor.js"
import { watchActor } from "./autosave.js"
import type { PersistBinding } from "./binding.js"
import type { RowsOf } from "./children.js"
import { type Codec, treeCodec, type Saved } from "./codec.js"
import type { Snapshot, StateOf } from "./model.js"
import type { Position } from "./nodes.js"
import type { TreeOf } from "./position.js"
import type { Observable } from "./session.js"
import {
  type PersistFailure,
  type Loaded,
  type Stored,
  type Removed,
  reporter,
  type Missing,
  type StorageError,
  type Unreadable,
  remover,
} from "./storage.js"
import type { Tree } from "./tree.js"

export interface SyncStorage {
  readonly getItem: (key: string) => string | null
  readonly setItem: (key: string, value: string) => void
  readonly removeItem?: (key: string) => void
}

export interface PersisterOptions {
  readonly onError?: ((error: PersistFailure) => void) | undefined
}

export interface SyncPersister<Target, S, App, State extends Snapshot = Snapshot, Rows = any> {
  readonly load: (key: string) => Loaded<S>
  readonly save: (key: string, target: Target) => Stored
  readonly remove: (key: string) => Removed
  readonly attach: (app: App, key: string) => () => void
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
