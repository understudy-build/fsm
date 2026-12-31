import type { Viewed } from "./binding.js"
import { descendants } from "./view.js"

export type Source<V> = {
  readonly get: () => V
  readonly subscribe: (notify: () => void) => () => void
}

/** Follow an actor and its children: `get` returns actor.view. */
export function observe<V>(app: Viewed<V>): Source<V> {
  const children = descendants(app)
  return {
    get: () => app.view,
    subscribe(notify: () => void) {
      const leave = app.subscribe(notify)
      const unlisten = children?.listen(notify)
      return () => {
        unlisten?.()
        leave()
      }
    },
  }
}
