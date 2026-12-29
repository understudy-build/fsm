import { observers, type Observable } from "./actor.js"
import { stopped, type Snapshot } from "./model.js"
import type { Waiter } from "./send.js"
import { jobs, tree, type Live } from "./tree.js"

function isTreeBusy(app: Live): boolean {
  const branch = app.children[tree]
  if (!branch) return false
  if (branch.busy()) return true
  const map = branch.branches()
  // Children exist only once the actor starts.
  if (!map) return true
  for (const family of map.values()) {
    for (const {
      child: { active, saved },
    } of family.values()) {
      if (active) {
        if (isTreeBusy(active.ref)) return true
      } else if (!saved || saved.completion === "pending") {
        return true
      }
    }
  }
  return false
}

type Child = Live & { readonly [observers]?: Set<Waiter> }
/** Every live child below an actor. */
function descendants({ children }: Live): Child[] {
  return [...(children[tree]?.branches()?.values() ?? [])].flatMap((family) =>
    [...family.values()].flatMap(({ child: { active } }) =>
      active ? [active.ref, ...descendants(active.ref)] : [],
    ),
  )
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
    missed = isTree && isTreeBusy(app as Live)
    if (!missed) onCommit(isTree ? app : app.get())
  }
  function onState(...[step, moment]: Parameters<Waiter>) {
    if (step === stopped) detach()
    else if ("state" in step) save()
    else if (isTree) onReply(step, moment)
  }
  // A reply that the machine refused still spent its task or timer.
  function onReply(...[step, { accept }]: Parameters<Waiter>) {
    if (accept !== undefined && !("state" in step) && step.status !== "stale") save()
  }
  waiters.add(onState)
  if (isTree) {
    // The tree tells of every step below. Only the child itself tells of a reply that it refused,
    // and of the end of a start that its own children were still part of.
    const heard = new Map<Child, () => void>()
    function hear(live: readonly Child[]) {
      for (const [child, leave] of heard) if (!live.includes(child)) leave()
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
      hear(descendants(app as Live))
      if (missed) save()
    }
    const onTree = () => {
      if (!active) return
      hear(descendants(app as Live))
      save()
    }
    hear(descendants(app as Live))
    const sources = [app.children?.[tree], app.children?.[jobs]]
    for (const source of sources) source?.hooks.add(onTree)
    unlisten = () => {
      for (const source of sources) source?.hooks.delete(onTree)
      hear([])
    }
  }
  // The caller gets no handle when its error handler throws here.
  try {
    if (moved) save()
  } catch (cause) {
    detach()
    throw cause
  }
  return detach
}
