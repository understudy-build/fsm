import { observers, type Observable } from "./actor.js"
import { stopped, type Snapshot } from "./model.js"
import type { Waiter, Waiters } from "./send.js"
import { jobs, tree, type Live } from "./tree.js"

/** Whether a child will still start or hand over its result, so that a later save can hold it. */
function unsettled(app: Child): boolean {
  const branch = app.children[tree]
  if (!branch) return false
  if (branch.phase() === "starting") return true
  const map = branch.branches()
  // Children exist only once the actor starts.
  if (!map) return true
  for (const family of map.values())
    for (const {
      child: { active, saved },
    } of family.values()) {
      if (active) {
        if (unsettled(active.ref)) return true
        // A child that failed stays missing. Let the codec reject the tree, so that `onError` hears it.
      } else if (branch.phase() !== "settled") {
        // A parent that threw on a result starts its work again only while it runs.
        const waits =
          saved?.completion === "failed"
            ? app[observers]?.running?.()
            : saved?.completion === "pending"
        if (!saved || waits) return true
      }
    }
  return false
}

type Child = Live & { readonly [observers]?: Waiters | undefined }
/** Every live child below an actor. */
function descendants(app: Live, found = new Set<Child>()): Set<Child> {
  for (const family of app.children[tree]?.branches()?.values() ?? [])
    for (const { child } of family.values())
      if (child.active) descendants(child.active.ref, found.add(child.active.ref))
  return found
}

type Following = {
  isTree: boolean
  /** The state changed before this attached, so save it once before the next commit. */
  moved: boolean
  onCommit: (target: unknown) => void
}

/** Save an actor after every commit, and after a reply that only spent its work. */
export function watchActor(
  app: Observable<Snapshot> & Partial<Live>,
  { isTree, moved, onCommit }: Following,
): () => void {
  const waiters = app[observers]
  if (!waiters) return () => {}
  let unlisten: (() => void) | undefined
  let active = true
  // A step came while part of the tree was still starting.
  let missed = false
  function detach() {
    if (!active) return
    active = false
    waiters!.delete(onState)
    unlisten?.()
    unlisten = undefined
  }
  function save() {
    missed = isTree && unsettled(app as Live)
    if (missed) return
    if (isTree) hear(descendants(app as Live))
    onCommit(isTree ? app : app.get())
  }
  function onState(...[step, moment]: Parameters<Waiter>) {
    if (step === stopped) detach()
    else if ("state" in step) save()
    else if (isTree) onReply(step, moment)
  }
  // A reply that the machine refused still spent its task or timer. A send from a region has an origin.
  function onReply(...[step, { accept, origin }]: Parameters<Waiter>) {
    if (accept && !origin && !("state" in step) && step.status !== "stale") save()
  }
  // The tree tells of every step below. Only the child itself tells of a reply that it refused,
  // and of the end of a start that its own children were still part of.
  const heard = new Map<Child, () => void>()
  function hear(live: ReadonlySet<Child>) {
    for (const [child, leave] of heard) if (!live.has(child)) leave()
    for (const child of live) {
      if (heard.has(child)) continue
      const replies = child[observers]
      const starts = child.children[tree]?.hooks
      replies?.add(onReply)
      starts?.add(onStart)
      heard.set(child, () => {
        heard.delete(child)
        replies?.delete(onReply)
        starts?.delete(onStart)
      })
    }
  }
  const onStart = () => {
    if (missed) save()
  }
  const onTree = () => {
    if (active) save()
  }
  waiters.add(onState)
  if (isTree) {
    hear(descendants(app as Live))
    const sources = [app.children?.[tree], app.children?.[jobs]]
    for (const source of sources) source?.hooks.add(onTree)
    unlisten = () => {
      for (const source of sources) source?.hooks.delete(onTree)
      hear(new Set())
    }
  }
  try {
    if (moved) save()
  } catch (cause) {
    // The caller gets no handle to detach with.
    detach()
    throw cause
  }
  return detach
}
