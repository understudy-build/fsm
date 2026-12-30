import { rawBrowser } from "../model.js"
import {
  actions,
  bind,
  derive,
  fixed,
  observe,
  readItem,
  TextRow,
  type RowContext,
} from "./bind.js"
import { isPlace, occupy, type Place } from "./element.js"
import { onDispose, owner, setup } from "./owner.js"
import { populate } from "./structure.js"
import { content, scalar } from "./text.js"
import * as trace from "./trace.js"
import { batch, queueRef, restore, transaction } from "./transaction.js"
export { aggregate } from "./aggregate.js"
export { derive, fixed, lookup } from "./bind.js"
export { edit } from "./edit.js"
export { fields, update } from "./fields.js"
export { keyed } from "./list.js"
export { patch } from "./patch.js"
export { branch } from "./structure.js"

declare const process: { env: { NODE_ENV?: string } }

type Scalar = string | number | boolean | null | undefined
type Child = Node | Scalar | readonly Child[]
type Properties<E> = {
  [
    K in keyof E &
      (
        | "value"
        | "checked"
        | "disabled"
        | "selected"
        | "readOnly"
        | "required"
        | "multiple"
        | "muted"
        | "controls"
        | "playsInline"
        | "autoplay"
        | "loop"
        | "preload"
        | "type"
        | "placeholder"
        | "src"
        | "href"
        | "alt"
        | "name"
        | "rows"
        | "cols"
        | "min"
        | "max"
        | "step"
        | "width"
        | "height"
        | "htmlFor"
        | "tabIndex"
        | "hidden"
        | "id"
        | "title"
      )
  ]?: E[K] | null | undefined
}
type Events<E> = {
  [K in keyof HTMLElementEventMap as `on${Capitalize<K>}`]?: (
    event: HTMLElementEventMap[K] & { currentTarget: E },
  ) => unknown
}
export namespace JSX {
  export type Element = Node
  export interface IntrinsicAttributes {
    key?: string | number
  }
  export interface ElementChildrenAttribute {
    children: unknown
  }
  export type IntrinsicElements = {
    [K in keyof HTMLElementTagNameMap]: IntrinsicAttributes &
      Properties<HTMLElementTagNameMap[K]> &
      Events<HTMLElementTagNameMap[K]> & {
        class?: string | undefined
        role?: string
        style?: string
        children?: Child
        /** A callback, or an `element()`. It stays the same for as long as the element exists. */
        ref?: ((node: HTMLElementTagNameMap[K]) => void) | Place<HTMLElementTagNameMap[K]>
        /** Like `ref`, for a place that can change while the element stays: a row of `elements()`. */
        lend?: Place<HTMLElementTagNameMap[K]> | undefined
        [attribute: `aria-${string}` | `data-${string}`]: Scalar
      }
  }
}

// Keep the detached original private. A ref or user code may change any
// mounted copy. Never create a document or a node at module evaluation.
export function template(build: () => Node) {
  let original: Node | undefined
  return () => {
    if (original?.ownerDocument !== document) original = build()
    return original.cloneNode(true)
  }
}

const binding = Symbol()
export function dynamic<T>(read: () => T) {
  return { [binding]: read }
}

function isBinding(value: unknown): value is ReturnType<typeof dynamic> {
  return typeof value === "object" && value !== null && binding in value
}
function apply(value: unknown, write: (value: unknown) => void) {
  if (isBinding(value)) bind(value[binding], write)
  else write(value)
}

export function textRow(tag: string, label: (item: () => unknown) => unknown) {
  const view = { tag, read: () => label(readItem), display }
  return <T>(value: T, context: RowContext) => new TextRow(value, { context, label: view })
}

function display(parent: ParentNode, { value, reactive }: { value: unknown; reactive: boolean }) {
  // JSX children forwarded through props already own their bindings.
  if (!reactive && (value instanceof Node || Array.isArray(value))) return append(parent, value)
  const label = content(value)
  const node = document.createTextNode(label)
  parent.appendChild(node)
  return { node, value: label }
}

function append(parent: ParentNode, child: unknown) {
  if (typeof child === "string" || typeof child === "number") {
    // The browser can append a literal directly. Only bindings need a text handle.
    parent.append(String(child))
  } else if (Array.isArray(child)) {
    for (const item of child) append(parent, item)
  } else if (child instanceof Node) {
    // Moving a node out of the committed tree is a mutation too.
    if (!child.parentNode) parent.append(child)
    else {
      const slot = document.createComment("")
      parent.append(slot)
      transaction().writes.push(() => slot.replaceWith(child))
    }
  } else if (isBinding(child)) {
    observe(child[binding], (value, reactive) => display(parent, { value, reactive }))
  } else if (child != null && typeof child !== "boolean") {
    parent.append(content(child))
  }
}

export function Fragment({ children }: { children?: Child }) {
  const fragment = document.createDocumentFragment()
  append(fragment, children)
  return fragment
}

function listen(
  element: HTMLElement,
  { event, value, checks }: { event: string; value: unknown; checks: (() => void)[] | undefined },
) {
  let handler: ((event?: Event) => unknown) | undefined
  function dispatch(event: Event) {
    batch(() => {
      checks?.forEach(restore)
      if (handler && actions.has(handler)) handler()
      else handler?.(event)
    })
  }
  apply(value, (next) => {
    transaction().writes.push(() => {
      handler = next as typeof handler
    })
  })
  element.addEventListener(event, dispatch)
  onDispose(() => element.removeEventListener(event, dispatch))
}

export function jsx(
  tag: string | ((props: Record<string, unknown>) => Node),
  props: Record<string, unknown>,
): Node {
  if (typeof tag === "function") {
    for (const [key, value] of Object.entries(props)) {
      if (isBinding(value)) Object.defineProperty(props, key, { get: derive(value[binding]) })
    }
    if (tag === Fragment) return Fragment(props)
    return setup(() => {
      if (!rawBrowser && process.env.NODE_ENV !== "production") trace.component(tag)
      return tag(props)
    }, owner()).value
  }
  const element = document.createElement(tag)
  const child = props.children
  append(element, child)
  if (child instanceof Node) populate.get(child)?.(element, props.ref)
  const checks: (() => void)[] | undefined =
    (tag === "input" || tag === "textarea" || tag === "select") &&
    ("value" in props || "checked" in props)
      ? []
      : undefined
  for (const key in props) {
    if (key === "children" || key === "ref" || !Object.hasOwn(props, key)) continue
    const value = props[key]
    if (!rawBrowser && process.env.NODE_ENV !== "production") {
      if (isBinding(value)) trace.target(value[binding], { node: element, property: key })
    }
    if (key === "lend") {
      apply(value, occupy(element))
    } else if (key.startsWith("on")) {
      listen(element, { event: key.slice(2).toLowerCase(), value, checks })
    } else if (
      typeof value === "string" &&
      !tag.includes("-") &&
      /^(role|class|(?:aria|data)-[a-z0-9-]+)$/.test(key)
    ) {
      // Detached literal attributes must already be present when a template
      // is cloned. Keep property setters and custom elements in the commit.
      element.setAttribute(key, value)
    } else if (key in element && key !== "style" && key !== "role") {
      let accepted: unknown
      function sync() {
        // Writing the current textarea value can reset a browser selection.
        const current: unknown = Reflect.get(element, key)
        const target = accepted ?? (typeof current === "boolean" ? false : "")
        return !Object.is(current, target) && Reflect.set(element, key, target)
      }
      if (checks && (key === "value" || key === "checked")) checks.push(sync)
      apply(value, (next) => {
        transaction().writes.push(() => {
          accepted = next
          const written = sync()
          if (!rawBrowser && process.env.NODE_ENV !== "production" && !written && isBinding(value))
            trace.unchanged(value[binding])
        })
      })
    } else {
      apply(value, (next) => {
        const attr = next == null ? null : scalar(next)
        transaction().writes.push(() => {
          if (attr == null) element.removeAttribute(key)
          else element.setAttribute(key, attr)
        })
      })
    }
  }
  const ref = isBinding(props.ref) ? fixed(props.ref[binding]) : props.ref
  if (isPlace(ref)) occupy(element)(ref)
  else queueRef(ref, element)
  return element
}

// The automatic JSX runtime calls jsxs for multiple children.
export const jsxs = jsx
