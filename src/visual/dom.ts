import type { Attributes, Mark, Renderer } from "@understudy-build/figure"

type Handler = (event: never) => void
/** A node to draw. A string is text. `data-key` keeps an element through a change of its siblings. */
export type Drawn =
  | string
  | {
      readonly tag: string
      readonly svg?: true
      readonly attrs: Readonly<Record<string, string | number | boolean | Handler | undefined>>
      readonly children: readonly Drawn[]
    }
type Shape = Exclude<Drawn, string>

/** Describe an element. A function under `onclick` listens, `false` and `undefined` leave out. */
export const h = (
  tag: string,
  attrs: Shape["attrs"] = {},
  children: Drawn | readonly (Drawn | false | undefined)[] = [],
): Drawn => ({
  tag,
  attrs,
  children: (Array.isArray(children)
    ? (children as readonly (Drawn | false | undefined)[])
    : [children as Drawn]
  ).filter((child): child is Drawn => child !== false && child !== undefined),
})

const render: Renderer<Drawn> = (
  tag,
  { attrs, children }: { attrs: Attributes; children: readonly Drawn[] | string },
) => ({
  tag,
  svg: true,
  attrs,
  children: typeof children === "string" ? [children] : children,
})
/** A mark of `figure` as part of the page. */
export const draw = (mark: Mark): Drawn => mark(render)

/**
 * Make the children of an element match. Nodes stay where they can, so focus, scroll positions and
 * half-written fields survive every redraw.
 */
export function fill(parent: Element, children: readonly Drawn[]) {
  const keys = new Set(
    children.map((child) => typeof child !== "string" && child.attrs["data-key"]),
  )
  const kept = new Map<string, Element>()
  for (const node of Array.from(parent.children)) {
    const key = node.getAttribute("data-key")
    if (key === null) continue
    if (keys.has(key)) kept.set(key, node)
    else node.remove()
  }
  let at: ChildNode | null = parent.firstChild
  for (const child of children) {
    if (typeof child === "string") {
      if (at?.nodeType === 3) {
        if (at.nodeValue !== child) at.nodeValue = child
        at = at.nextSibling
      } else parent.insertBefore(parent.ownerDocument.createTextNode(child), at)
      continue
    }
    const key = child.attrs["data-key"] as string | undefined
    const same = (node: Node | null): node is Element =>
      node instanceof Element &&
      node.localName === child.tag &&
      (node.getAttribute("data-key") ?? undefined) === key
    const known = key === undefined ? at : (kept.get(key) ?? null)
    let node: Element
    if (same(known)) node = known
    else node = create(parent.ownerDocument, child)
    if (node === at) at = at.nextSibling
    else parent.insertBefore(node, at)
    update(node, child)
  }
  while (at) {
    const next: ChildNode | null = at.nextSibling
    at.remove()
    at = next
  }
}

const create = (owner: Document, { tag, svg }: Shape): Element =>
  svg ? owner.createElementNS("http://www.w3.org/2000/svg", tag) : owner.createElement(tag)

const before = new WeakMap<Element, Shape>()
function update(node: Element, shape: Shape) {
  const last = before.get(node)?.attrs ?? {}
  before.set(node, shape)
  for (const name of Object.keys(last)) if (!(name in shape.attrs)) set(node, name, undefined)
  for (const [name, value] of Object.entries(shape.attrs))
    if (last[name] !== value) set(node, name, value)
  fill(node, shape.children)
}
function set(node: Element, name: string, value: Shape["attrs"][string]) {
  if (name.startsWith("on")) Object.assign(node, { [name]: value ?? null })
  else if (value === undefined || value === false) node.removeAttribute(name)
  else node.setAttribute(name, value === true ? "" : String(value))
}
