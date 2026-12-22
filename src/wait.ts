import { observers, type Observable } from "./actor.js"
import type { Snapshot, Variant } from "./model.js"

export class Stopped extends Error {
  override readonly name = "Stopped"
  constructor() {
    super("Actor stopped before reaching the requested state")
  }
}

/** Observe even transient commits without starting work or owning a subscription. */
export function waitFor<S extends Snapshot, const K extends S["state"]>(
  view: Observable<S>,
  target: K | { readonly state: K; readonly signal?: AbortSignal },
) {
  const { state, signal } = typeof target === "string" ? { state: target, signal: undefined } : target
  return new Promise<Variant<S, K>>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const clear = () => {
      waiters?.delete(visit)
      signal?.removeEventListener("abort", abort)
    }
    function abort() {
      clear()
      reject(signal?.reason)
    }
    function visit(next?: S) {
      if (next && next.state !== state) return
      clear()
      if (next) resolve(next as Variant<S, K>)
      else reject(new Stopped())
    }
    const now = view.get()
    if (now.state === state) return resolve(now as Variant<S, K>)
    const waiters = view[observers]
    if (!waiters) return reject(new Stopped())
    signal?.addEventListener("abort", abort, { once: true })
    waiters.add(visit)
  })
}
