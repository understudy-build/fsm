import { rawBrowser } from "../model.js"
import { bind } from "./bind.js"
import { onDispose, owner, setup, type Owner } from "./owner.js"
import * as trace from "./trace.js"
import { shutdown, invalidate, transaction, type Root } from "./transaction.js"

declare const process: { env: { NODE_ENV?: string } }

// A fragment can finish building its children once JSX creates the element.
export const populate = new WeakMap<Node, (parent: HTMLElement, ref: unknown) => void>()

// Anchors also cover fragments whose top-level children change after insertion.
export function region() {
  const start = document.createComment("")
  const end = document.createComment("")
  const fragment = document.createDocumentFragment()
  fragment.append(start, end)
  function clear() {
    while (start.nextSibling && start.nextSibling !== end) start.nextSibling.remove()
  }
  return {
    fragment,
    start,
    end,
    clear,
    remove() {
      clear()
      start.remove()
      end.remove()
    },
  }
}

export function mount(root: Element, render: () => Node): () => void {
  const target: Root = { pending: new Set(), closed: false, failures: 0 }
  let mounted: Owner | undefined
  function prepare() {
    const { range, node, scope } = setup(() => {
      const range = region()
      onDispose(range.remove)
      return { range, node: render(), scope: owner() }
    }, target).value
    transaction().discard.push(scope)
    transaction().writes.push(() => {
      mounted = scope
      range.end.before(node)
      root.append(range.fragment)
    })
  }
  try {
    invalidate([{ root: target, order: 0, prepare }])
  } catch (error) {
    mounted?.dispose()
    throw error
  }
  return () => shutdown(target, mounted)
}

/** Keep the subtree while the key is unchanged, including across a new visit. */
export function branch<K>(key: () => K, render: (key: K) => Node | null): DocumentFragment {
  const range = region()
  let active: Owner | undefined
  const parent = owner()
  if (!rawBrowser && process.env.NODE_ENV !== "production")
    trace.target(key, { node: range.start, property: "branch" })
  bind(key, (value) => {
    const work = transaction()
    if (active) {
      work.leaving.add(active)
      work.writes.push(active)
    }
    const next = setup(() => render(value), parent)
    if (next.scope) work.discard.push(next.scope)
    work.writes.push(() => {
      active = next.scope
      range.clear()
      if (next.value) range.end.before(next.value)
    })
  })
  return range.fragment
}
