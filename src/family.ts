import type { Key } from "./actor.js"
import type { Launch, Lifetime, Runner } from "./work.js"

/** A keyed watch owns one stream per selected key. */
export function keyedRunner(
  owner: Lifetime & {
    readonly when?: ((data: unknown) => boolean) | undefined
    readonly keys: (data: unknown) => ReadonlySet<Key>
    readonly start: (id: Key, data: unknown, launch: Launch) => void
  },
): Runner {
  type Entry = { controller: AbortController }
  const family = new Map<Key, Entry>()
  let host: Launch | undefined

  function startMissing(data: unknown, ids: ReadonlySet<Key> | undefined) {
    if (!ids?.size || !host) return
    const launch = host
    for (const id of ids) {
      if (family.has(id)) continue
      const entry: Entry = { controller: new AbortController() }
      family.set(id, entry)
      const current = () => launch.current() && family.get(id) === entry
      try {
        owner.start(id, data, {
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
      if (!nextKey) host = undefined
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
    sync(data, key) {
      startMissing(data, key as ReadonlySet<Key> | undefined)
    },
    run(data, launch) {
      host = launch
      startMissing(data, launch.key as ReadonlySet<Key> | undefined)
    },
  }
}
