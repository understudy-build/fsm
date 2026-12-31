import type { Restored, Saved } from "./codec.js"
import type { PersisterOptions } from "./persister.js"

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

/** Throws when the storage has no `removeItem`, or denies access to it. */
export function remover<R>(storage: { readonly removeItem?: (key: string) => R }) {
  const { removeItem } = storage
  if (!removeItem) throw new TypeError("This storage has no removeItem")
  return (key: string) => removeItem.call(storage, key)
}

/** A handler that throws must not cut short the commit or the write that it hears about. */
export function reporter(options: PersisterOptions | undefined) {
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
