import { observers, type Actor } from "./actor.js"
import type { Tagged, Variant } from "./model.js"

export class Stopped extends Error {
  readonly _tag = "Stopped"
  override readonly name = "Stopped"
  constructor() {
    super("Actor stopped before reaching the requested state")
  }
}

/** Observe even transient commits without starting work or owning a subscription. */
export function waitFor<S extends Tagged, const K extends S["_tag"]>(
  view: Pick<Actor<S, never, never, never, never>, "get" | typeof observers>,
  target: K | { readonly tag: K; readonly signal?: AbortSignal },
) {
  const waiters = view[observers]
  const { tag, signal } = typeof target === "string" ? { tag: target, signal: undefined } : target
  return new Promise<Variant<S, K>>((resolve, reject) => {
    function clear() {
      waiters.delete(visit)
      signal?.removeEventListener("abort", abort)
    }
    function abort() {
      clear()
      reject(signal?.reason)
    }
    function visit(next?: S) {
      if (next && next._tag !== tag) return
      clear()
      if (next) resolve(next as Variant<S, K>)
      else reject(new Stopped())
    }
    if (signal?.aborted) return abort()
    signal?.addEventListener("abort", abort, { once: true })
    waiters.add(visit)
    visit(view.get())
  })
}
