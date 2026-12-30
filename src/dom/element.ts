import { rawBrowser } from "../model.js"
import type { Supply } from "../slot.js"
import { onDispose, owner } from "./owner.js"
import { queueOnce, queueSettled, transaction, type Root } from "./transaction.js"

declare const process: { env: { NODE_ENV?: string } }

const attach = Symbol()
/** A place that holds an element while the page shows it. */
export interface Place<in E extends HTMLElement> {
  readonly [attach]: (node: E, root: Root) => () => void
}

/** One element of the page. Mark it with `ref={it}` and supply it to an actor under `resources`. */
export interface ElementRef<in out E extends HTMLElement> extends Supply<E>, Place<E> {
  /** Supply only what the machine uses. Each element that takes the place is mapped once. */
  readonly map: <V extends {}>(select: (node: E) => V) => Supply<V>
}

/** A row by its ID, in one particular result. */
export type Address<R, K = string> = { readonly result: R; readonly id: K }

/**
 * The rows of a list. An address has no value until the page shows its result. From then on it has
 * the row, or null when the result came without that row.
 */
export interface ElementRefs<in out E extends HTMLElement, in R, in K = string> extends Supply<
  E | null,
  Address<R, K>
> {
  /** Mark the element around the rows with `lend={rows.of(result)}`, also when there are none. */
  readonly of: (result: R) => Place<HTMLElement>
  /** Mark each row with `lend={rows.at(id)}`. */
  readonly at: (id: K) => Place<E>
}

/** Tell borrowers of changes once pending updates have reached the page. */
function board(check?: () => void) {
  const listeners = new Set<{ notify: () => void }>()
  let place: Root | undefined
  function tell() {
    check?.()
    for (const entry of Array.from(listeners)) if (listeners.has(entry)) entry.notify()
  }
  return {
    // A commit can move an element, or replace it in two writes. Borrowers only see the result.
    change(root?: Root) {
      if (root) place = root
      queueOnce(tell)
    },
    subscribe(notify: () => void) {
      const entry = { notify }
      listeners.add(entry)
      return () => void listeners.delete(entry)
    },
    settle(use: (ok: boolean) => void) {
      queueSettled(place, { use, recovered: tell })
    },
  }
}

export function element<E extends HTMLElement>(): ElementRef<E> {
  const { change, ...events } = board()
  let current: { readonly node: E; readonly root: Root } | undefined
  // An unmount takes everything away at once, before the first cleanup runs.
  const live = () => (current?.root.closed ? undefined : current)
  return {
    ...events,
    get: () => live()?.node,
    publication: live,
    map<V extends {}>(select: (node: E) => V) {
      // A detached node must be collectible even when nobody reads the supply again.
      const values = new WeakMap<object, V>()
      return {
        ...events,
        publication: live,
        get() {
          const next = live()
          if (!next) return
          if (!values.has(next)) values.set(next, select(next.node))
          return values.get(next)
        },
      }
    },
    [attach](node, root) {
      const mine = { node, root }
      current = mine
      change(root)
      return () => {
        if (current !== mine) return
        current = undefined
        change()
      }
    },
  }
}

export function elements<E extends HTMLElement, R, K = string>(): ElementRefs<E, R, K> {
  const rows = new Map<K, { readonly node: E; readonly root: Root }>()
  let list: { readonly result: R; readonly root: Root } | undefined
  const { change, ...events } = board(() => {
    if (rawBrowser || process.env.NODE_ENV === "production" || list) return
    for (const { root } of rows.values())
      if (!root.closed)
        throw new Error("Add lend={rows.of(result)} to the element around the rows of a list")
  })
  return {
    ...events,
    get({ result, id }) {
      if (!list || list.root.closed || !Object.is(list.result, result)) return undefined
      return rows.get(id)?.node ?? null
    },
    of: (result) => ({
      [attach](_, root) {
        const mine = { result, root }
        list = mine
        change(root)
        return () => {
          if (list !== mine) return
          list = undefined
          change()
        }
      },
    }),
    at: (id) => ({
      [attach](node, root) {
        const mine = { node, root }
        rows.set(id, mine)
        change(root)
        return () => {
          // Two elements can trade IDs within one commit.
          if (rows.get(id) !== mine) return
          rows.delete(id)
          change()
        }
      },
    }),
  }
}

export function isPlace(value: unknown): value is Place<HTMLElement> {
  return typeof value === "object" && value !== null && attach in value
}

/** Keep one element in the latest place it was given, until the element leaves. */
export function occupy(node: HTMLElement) {
  const scope = owner()
  let revoke: (() => void) | undefined
  function leave() {
    const last = revoke
    revoke = undefined
    last?.()
  }
  onDispose(leave)
  return (next: unknown) => {
    transaction().writes.push(() => {
      leave()
      if (isPlace(next) && !scope.disposed) revoke = next[attach](node, scope.root)
    })
  }
}
