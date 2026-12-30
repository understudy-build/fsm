import { onDispose, owner } from "./owner.js"
import { queueCallback } from "./transaction.js"

/**
 * Create a scheduler owned by this component. Pass it a callback from a handler or
 * ref to run once pending updates reach the DOM, unless this component leaves first.
 */
export function afterCommit() {
  const { root } = owner()
  let live = true
  onDispose(() => {
    live = false
  })
  return (callback: () => void) => {
    queueCallback(root, () => {
      if (live) callback()
    })
  }
}
