import type { Key } from "./actor.js"
import type { Tagged } from "./model.js"
import type { Launch, Lifetime, Runner } from "./work.js"

/** A keyed watch owns one stream per selected key. */
export function keyedRunner(
  owner: Lifetime & {
    readonly when?: ((state: Tagged) => boolean) | undefined
    readonly keys: (state: Tagged) => ReadonlySet<Key>
    readonly start: (id: Key, state: Tagged, launch: Launch) => void
  },
): Runner {
  type Entry = { controller: AbortController }
  const family = new Map<Key, Entry>()
  let host: Launch | undefined

  function startMissing(state: Tagged, ids: ReadonlySet<Key> | undefined) {
    if (!ids?.size || !host) return
    const launch = host
    for (const id of ids) {
      if (family.has(id)) continue
      const entry: Entry = { controller: new AbortController() }
      family.set(id, entry)
      const current = () => launch.current() && family.get(id) === entry
      try {
        owner.start(id, state, {
          key: id,
          signal: entry.controller.signal,
          parent: launch.parent,
          current,
          ready: launch.ready,
          send(event, options) {
            launch.send(event, { ...options, guard: current })
          },
        })
      } catch (cause) {
        if (current()) launch.parent.report(cause)
      }
      if (!launch.current() || !launch.ready()) break
    }
  }

  return {
    ...(owner.keep ? { keep: owner.keep } : { state: owner.state! }),
    when: owner.when,
    key: owner.keys,
    same: () => true,
    reconcile(nextKey) {
      const keepIds = nextKey as ReadonlySet<Key> | undefined
      const controllers: AbortController[] = []
      for (const [id, entry] of family) {
        if (!keepIds?.has(id)) {
          family.delete(id)
          controllers.push(entry.controller)
        }
      }
      if (controllers.length) return () => controllers.forEach((c) => c.abort())
      return undefined
    },
    detach() {
      host = undefined
      if (!family.size) return undefined
      const controllers = Array.from(family.values(), (entry) => entry.controller)
      family.clear()
      return () => controllers.forEach((c) => c.abort())
    },
    sync(state, key) {
      startMissing(state, key as ReadonlySet<Key> | undefined)
    },
    run(state, launch) {
      host = launch
      startMissing(state, launch.key as ReadonlySet<Key> | undefined)
    },
  }
}
