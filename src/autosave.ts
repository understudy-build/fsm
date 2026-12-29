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

/** Where every live child below an actor tells what becomes of its messages. */
function childWaiters({ children }: Live, found = new Set<Set<Waiter>>()) {
  for (const family of children[tree]?.branches()?.values() ?? [])
    for (const { child } of family.values()) {
      const ref: (Live & { readonly [observers]?: Set<Waiter> }) | undefined = child.active?.ref
      if (!ref) continue
      if (ref[observers]) found.add(ref[observers])
      childWaiters(ref, found)
    }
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
  function detach() {
    if (!active) return
    active = false
    waiters!.delete(onState)
    unlisten?.()
    unlisten = undefined
  }
  function save() {
    if (!isTree) onCommit(app.get())
    else if (!isTreeBusy(app as Live)) onCommit(app)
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
    // A child tells of its own steps, and here of the replies that it refused.
    let heard = new Set<Set<Waiter>>()
    function hear(live = childWaiters(app as Live)) {
      for (const each of heard) if (!live.has(each)) each.delete(onReply)
      for (const each of live) each.add(onReply)
      heard = live
    }
    const onTree = () => {
      if (!active) return
      hear()
      save()
    }
    hear()
    const sources = [app.children?.[tree], app.children?.[jobs]]
    for (const source of sources) source?.hooks.add(onTree)
    unlisten = () => {
      for (const source of sources) source?.hooks.delete(onTree)
      hear(new Set())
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
