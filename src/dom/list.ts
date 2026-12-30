import { rawBrowser } from "../model.js"
import { bind, reader, stage, type RowContext, type TextRow } from "./bind.js"
import { owner, register, setup, type Owner } from "./owner.js"
import { populate, region } from "./structure.js"
import { content } from "./text.js"
import * as trace from "./trace.js"
import { Slot, transaction } from "./transaction.js"

declare const process: { env: { NODE_ENV?: string } }

// JSX evaluates children before it creates their parent. A fresh JSX
// element can adopt a text list while both are still being prepared.
type Assembly = { nodes: Element[]; parent?: HTMLElement }

type Key = string | number
type Range = Element | ReturnType<typeof region>
// Plain rows need only their DOM node.
type Row<T> =
  | Element
  | TextRow<T>
  | { range: Element; text: Text; value: T; scope?: never }
  | { range: Range; scope: Owner | undefined; item: Slot<T> | undefined }

// A detached element supplies its own boundaries. Fragments can later
// change their top-level children, so keep anchors even for empty rows.
function append(group: DocumentFragment, node: Node): Range {
  if (node.nodeType === Node.ELEMENT_NODE && !node.parentNode) {
    const element = node as Element
    group.appendChild(element)
    return element
  }
  const range = region()
  group.append(range.fragment)
  // A component may return a node still in use by the committed tree.
  transaction().writes.push(() => range.end.before(node))
  return range
}

// A duplicate leaves the tentative index the same size. Abort before
// any row can use the overwritten position.
function insert(index: Map<Key, number>, id: Key) {
  if (typeof id !== "string" && typeof id !== "number")
    throw new TypeError("Expected a string or number row key")
  const position = index.size
  index.set(id, position)
  if (index.size === position) throw new Error("Duplicate row key: " + id)
  return position
}

function positions<T>(values: readonly T[], view: { key: (item: T) => Key }) {
  const index = new Map<Key, number>()
  for (let i = 0; i < values.length; i++) insert(index, view.key(values[i]!))
  return index
}

function rangeOf<T>(row: Row<T>) {
  return "nodeType" in row ? row : row.range
}

// A list may share its parent with other lists, static siblings or nodes
// inserted during a yield. Check the actual span at commit before clearing.
function remove<T>(
  rows: Row<T>[],
  { end, removing }: { end: Comment; removing?: Element | undefined },
) {
  const parent = end.parentNode
  if (rows.length && parent && parent.lastChild === end) {
    let child = parent.firstChild
    let i = 0
    while (i < rows.length && child && child === rangeOf(rows[i]!)) {
      child = child.nextSibling
      i++
    }
    if (i === rows.length && child === end) {
      if (parent === removing) return
      // WebKit renumbers every following marker on each removal, even in
      // replaceChildren(). Leave the anchor in place and clear from the tail.
      if (parent.nodeName === "UL" || parent.nodeName === "OL") {
        for (let i = rows.length - 1; i >= 0; i--) rangeOf(rows[i]!).remove()
      } else parent.replaceChildren(end)
      return
    }
  }
  for (const row of rows) rangeOf(row).remove()
}

function isGroup(part: Range | DocumentFragment): part is DocumentFragment {
  return "nodeType" in part && part.nodeType === Node.DOCUMENT_FRAGMENT_NODE
}

// tails[i] ends an increasing subsequence of length i + 1 at the earliest
// possible old position. Follow its links backwards during placement so
// retained rows in the longest subsequence never leave the DOM.
type Link = { position: number; range: Range; previous: Link | undefined }
function extend(tails: Link[], { position, range }: { position: number; range: Range }) {
  let low = 0
  let high = tails.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (tails[mid]!.position < position) low = mid + 1
    else high = mid
  }
  tails[low] = { position, range, previous: tails[low - 1] }
}

function place(range: Range, before: ChildNode) {
  const start = "nodeType" in range ? range : range.start
  const end = "nodeType" in range ? range : range.end
  if (end.nextSibling === before) return start
  const parent = before.parentNode!
  // A conventional insertion blurs a focused descendant. The suffix is
  // already sorted, so move the intervening siblings around that row instead.
  if (!parent.moveBefore && document.activeElement) {
    for (let child: ChildNode | null = start; child; child = child.nextSibling) {
      if (child.contains(document.activeElement)) {
        while (end.nextSibling && end.nextSibling !== before) start.before(end.nextSibling)
        return start
      }
      if (child === end) break
    }
  }
  let node: ChildNode = start
  while (true) {
    const next = node.nextSibling
    if (parent.moveBefore) parent.moveBefore(node, before)
    else before.before(node)
    if (node === end) return start
    node = next!
  }
}

export function keyed<T>(
  items: () => readonly T[],
  view: { key: (item: T) => Key; site?: trace.Location } & (
    | { text: string; attrs?: [string, string][]; label?: (value: T) => unknown }
    | { binding: (value: T, context: RowContext) => TextRow<T> }
    | { render: (item: () => T, key: Key) => Node }
    | { renderKey: (key: Key) => Node }
  ),
) {
  // The key check builds the index we will commit. Rows follow its insertion
  // order, so preparation and disposal can scan them without map entries.
  let index = new Map<Key, number>()
  let rows: Row<T>[] = []
  const end = document.createComment("")
  const fragment = document.createDocumentFragment()
  fragment.append(end)
  // A mounted row can acquire state or be changed by a consumer. Only
  // clone a private, childless template with the compiler's literal attrs.
  let template: HTMLElement | undefined
  if ("text" in view && view.attrs) {
    template = document.createElement(view.text)
    for (const [name, value] of view.attrs) template.setAttribute(name, value)
  }
  const parent = owner()
  const context: RowContext = { parent }
  if (!rawBrowser && process.env.NODE_ENV !== "production" && view.site)
    context.source = { items: new WeakRef(items), site: view.site }
  let container: Element | undefined
  register(parent, (removing) => {
    if ("text" in view) {
      // The root removes its entire range. Detach a plain list intact so
      // WebKit needn't renumber every marker after removing each row.
      const departing = parent.root.closed || removing === container
      return remove(rows, { end, removing: departing ? container : undefined })
    }
    for (const row of rows) {
      if (!("nodeType" in row)) row.scope?.dispose()
      rangeOf(row).remove()
    }
  })
  function update(row: Row<T>, value: T) {
    if ("nodeType" in row) return
    if ("text" in row && "label" in view) {
      // The list is the sole producer. Publish the new item with its text.
      if (Object.is(row.value, value)) return
      const next = view.label(value)
      const label = content(next)
      transaction().writes.push(() => {
        row.value = value
        if (row.text.data !== label) row.text.data = label
      })
      if (!rawBrowser && process.env.NODE_ENV !== "production") trace.row(row.text, { value: next })
    } else if ("version" in row) stage(row, value)
    else if ("item" in row && row.item) stage(row.item, value)
  }
  function* leave(prefix: number, retained: Uint8Array | undefined) {
    const work = transaction()
    if (!prefix && !retained && "text" in view) {
      // Plain labels own no subscriptions. A disjoint replacement can
      // remove the committed rows directly without copying every node.
      work.writes.push(() => remove(rows, { end }))
      return
    }
    let removed: { nodes: Element[]; scopes: Owner[] } | undefined
    for (let i = prefix; i < rows.length; i++) {
      if (work.parts) yield
      if (retained?.[i]) continue
      const row = rows[i]!
      const scope = "nodeType" in row ? undefined : row.scope
      const range = rangeOf(row)
      if (scope) work.leaving.add(scope)
      if (scope?.cleanup || !("nodeType" in range)) {
        // Keep lifecycle callbacks in order and remove even if cleanup fails.
        removed = undefined
        if (scope) {
          work.writes.push(
            "nodeType" in range && typeof scope.cleanup === "function"
              ? () => scope.dispose(range)
              : scope,
          )
        }
        work.writes.push(() => range.remove())
        continue
      }
      if (!removed) {
        const nodes: Element[] = []
        const scopes: Owner[] = []
        // Rows without user cleanup can still release subscriptions
        // together before clearing the contiguous DOM span.
        work.writes.push(() => {
          for (const scope of scopes) scope.dispose()
          remove(nodes, { end })
        })
        removed = { nodes, scopes }
      }
      if (scope === row) removed.scopes.push(scope)
      removed.nodes.push(range)
    }
  }
  function* reconcile(values: readonly T[], initial: Assembly | undefined) {
    const work = transaction()
    const suffix: T[] = []
    const changedRows: Row<T>[] = []
    const changedItems: T[] = []
    const readsItem = "render" in view || "binding" in view || "label" in view
    // A fresh synchronous list that only reads keys can finish indexing
    // without saving items, searching old rows or pausing between keys.
    const next =
      !rows.length && !readsItem && !work.parts ? positions(values, view) : new Map<Key, number>()
    // Resolve each incoming key once. Mark the old positions to keep
    // and fill the new positions before creating any missing rows.
    const prepared: Row<T>[] = []
    let retained: Uint8Array | undefined
    let last = -1
    let reordered = false
    function add(id: Key, value: T) {
      const position = insert(next, id)
      const previous = rows.length ? index.get(id) : undefined
      if (previous !== undefined) {
        if (previous < last) reordered = true
        last = previous
        retained ??= new Uint8Array(rows.length)
        retained[previous] = 1
        prepared[position] = rows[previous]!
      }
      if (readsItem) {
        if (!suffix.length) suffix.length = values.length - prefix
        suffix[position - prefix] = value
      }
    }
    // The index already has the committed keys in order. Collect only
    // changed items while that order holds, without reading any labels.
    let prefix = 0
    if (values.length === rows.length) {
      for (const expected of index.keys()) {
        const value = values[prefix]!
        const id = view.key(value)
        if (id !== expected) {
          // A reorder can also duplicate a key from the matching prefix.
          for (const key of index.keys()) {
            if (next.size === prefix) break
            prepared.push(rows[next.size]!)
            next.set(key, next.size)
            if (work.parts) yield
          }
          add(id, value)
          break
        }
        if (readsItem) {
          const row = rows[prefix]!
          if (
            !("nodeType" in row) &&
            !Object.is("value" in row ? row.value : row.item?.value, value)
          ) {
            changedRows.push(row)
            changedItems.push(value)
          }
        }
        prefix++
        if (work.parts) yield
      }
    }
    const stable = prefix === values.length && prefix === rows.length
    if (!stable) {
      prepared.length = values.length
      for (let i = next.size; i < values.length; i++) {
        const value = values[i]!
        add(view.key(value), value)
        if (work.parts) yield
      }
      if (rows.length) yield* leave(prefix, retained)
    }
    // Finish duplicate checks and queue removals before any label updates.
    for (let i = 0; i < changedRows.length; i++) {
      update(changedRows[i]!, changedItems[i]!)
      if (work.parts) yield
    }
    if (stable && !initial) return
    // A synchronous list prepares before JSX, a deferred one after JSX.
    // Only the first render may write directly into the new parent.
    const direct = work.parts && !initial?.parent ? undefined : initial
    // Assemble each run of new rows during interruptible preparation.
    // Only the retained ranges need individual placement at commit.
    const order: (DocumentFragment | Range)[] = []
    const tails: Link[] | undefined = reordered ? [] : undefined
    let group: DocumentFragment | undefined
    let position = 0
    for (const id of next.keys()) {
      const offset = position - prefix
      let row = prepared[position]
      if (!row) {
        if (!group && !direct) {
          group = document.createDocumentFragment()
          order.push(group)
        }
        if ("text" in view) {
          const element = template
            ? (template.cloneNode(false) as HTMLElement)
            : document.createElement(view.text)
          let label: unknown = id
          if (view.label) {
            const value = suffix[offset]!
            label = view.label(value)
            const text = document.createTextNode(content(label))
            element.appendChild(text)
            row = { range: element, text, value }
          } else {
            // Setting textContent to "" would omit the empty text node.
            if (id === "") element.append("")
            else element.textContent = String(id)
            row = element
          }
          if (!rawBrowser && process.env.NODE_ENV !== "production")
            trace.row(element.firstChild as Text, { source: context.source, value: label })
          // A plain label has no ref or cleanup. On rollback its detached
          // fragment can go away as a whole, without unlinking each child.
          if (!direct) group!.appendChild(element)
          else if (!direct.parent) direct.nodes.push(element)
          else direct.parent.insertBefore(element, end)
        } else if ("binding" in view) {
          row = view.binding(suffix[offset]!, context)
          work.discard.push(row.range, row)
          group!.appendChild(row.range)
        } else {
          let item: Slot<T> | undefined
          const target = group!
          const { scope, value: range } = setup(() => {
            if ("renderKey" in view) return append(target, view.renderKey(id))
            item = new Slot(suffix[offset]!)
            owner().item = item
            return append(target, view.render(reader(item), id))
          }, parent)
          work.discard.push(range)
          if (scope) work.discard.push(scope)
          row = !scope && "nodeType" in range ? range : { range, scope, item }
        }
      } else {
        group = undefined
        const range = rangeOf(row)
        if (tails) extend(tails, { position: index.get(id)!, range })
        order.push(range)
        if (offset >= 0 && readsItem) update(row, suffix[offset]!)
      }
      prepared[position++] = row
      if (work.parts) yield
    }
    work.writes.push(() => {
      // A component or fragment may forward a list without a JSX parent.
      if (initial && populate.delete(fragment) && initial.nodes.length) {
        const batch = document.createDocumentFragment()
        for (const node of initial.nodes) batch.appendChild(node)
        end.before(batch)
      }
      index = next
      rows = prepared
      let before: ChildNode = end
      let keep = tails?.at(-1)
      // The fallback in place() moves siblings around a focused row, which
      // requires a contiguous sorted suffix. Focus can change during a yield.
      const parent = end.parentNode
      if (
        keep &&
        !parent?.moveBefore &&
        parent !== document.activeElement &&
        parent?.contains(document.activeElement)
      )
        keep = undefined
      for (let i = order.length - 1; i >= 0; i--) {
        const part = order[i]!
        if (isGroup(part)) {
          const first = part.firstChild!
          before.before(part)
          before = first
        } else if (!reordered || part === keep?.range) {
          before = "nodeType" in part ? part : part.start
          keep = keep?.previous
        } else before = place(part, before)
      }
    })
  }
  let mounting = true
  if (!rawBrowser && process.env.NODE_ENV !== "production")
    trace.target(items, { node: end, property: "rows" })
  bind(items, (values) => {
    const { parts } = transaction()
    let initial: Assembly | undefined
    if (mounting && "text" in view) {
      const list: Assembly = { nodes: [] }
      initial = list
      populate.set(fragment, (element, ref) => {
        if (end.parentNode !== element) return
        populate.delete(fragment)
        // A consumer holding a ref must still see ordinary list cleanup.
        if (!ref) container = element
        list.parent = element
        for (const node of list.nodes) element.insertBefore(node, end)
      })
    }
    const steps = reconcile(values, initial)
    mounting = false
    // Only deferred transactions yield between keys and rows.
    if (parts) parts.push(steps)
    else steps.next()
  })
  return fragment
}
