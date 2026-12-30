/**
 * Something the owner of an actor lends to it for as long as it exists: a socket, a DOM node. The
 * machine declares what it does with it, and the actor runs that work only while both agree.
 */
export type Supply<V, K = void> = {
  /** What is there now, or undefined. Return the same value until it is replaced. */
  readonly get: (key: K) => V | undefined
  /** Call `notify` after each replacement, once `get` returns what is there now. */
  readonly subscribe: (notify: () => void) => () => void
  /**
   * Call `use` once the state that the actor just committed has reached what this lends, or with
   * false when it never will. Without it, what `get` returns is always up to date.
   */
  readonly settle?: (use: (ok: boolean) => void) => void
  /**
   * The identity of what `get` returns. Change it whenever the thing is lent anew, even when it is the
   * same object as before. Without it, the thing is its own identity.
   */
  readonly publication?: (key: K) => unknown
}

export type Slot<V> = Supply<V> & {
  /** Lend this from now on, in place of anything else. Returns what takes it back, unless another replaced it. */
  readonly attach: (value: V) => () => void
}

/** Hold one replaceable thing that somebody else owns. Any number of actors can borrow it. */
export function slot<V>(value?: V): Slot<V> {
  // Each time something is lent makes another object, so an old borrower never takes it for its own.
  let current: { readonly value: V } | undefined = value === undefined ? undefined : { value }
  // Two subscriptions with the same callback have independent lifetimes.
  const listeners = new Set<{ notify: () => void }>()
  function lend(next: typeof current) {
    // Every borrower compares with this, so all of them lose their hold before the first one hears of it.
    current = next
    for (const entry of Array.from(listeners)) if (listeners.has(entry)) entry.notify()
  }
  return {
    get: () => current?.value,
    publication: () => current,
    attach(value) {
      const mine = { value }
      lend(mine)
      return () => {
        if (current === mine) lend(undefined)
      }
    },
    subscribe(notify) {
      const entry = { notify }
      listeners.add(entry)
      return () => void listeners.delete(entry)
    },
  }
}
