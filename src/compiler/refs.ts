import type { ESTree as t } from "vite"

import { callable, children, type syntax } from "./syntax.js"

export type Read = { reader: string; field?: string }
type Use = { node: t.Node; reader: string }
type Input =
  | { kind: "source" }
  | { kind: "derived"; uses: Use[]; callable: boolean }
  | { kind: "prop"; component: t.Node; name: string | undefined }
type Pass = { component: t.Node; name: string; value: t.Node; uses: Use[] }
type Cause = { node: t.Node; pass?: Pass }
type Mode = "certain" | "possible" | "captured"

/** Find refs that always read a changing value when they are attached. A
 * component prop depends on its call site, so check after the whole module. */
export function refs({
  read,
  fail,
  text,
}: Pick<ReturnType<typeof syntax>, "fail" | "text"> & {
  read: (node: t.Node) => Read | undefined
}) {
  const inputs = new Map<string, Input>()
  const passes: Pass[] = []
  const attached: Use[][] = []

  // Callbacks capture all their inputs when they are prepared. Outside a
  // callback, follow only the operands that JavaScript must evaluate.
  function uses(root: t.Node) {
    const found: Use[] = []
    function visit(node: t.Node, mode: Mode): void {
      if (node.type === "JSXElement" || node.type === "JSXFragment") return
      const value = read(node)
      if (value) {
        if (mode !== "possible") found.push({ node, reader: value.reader })
        return
      }
      // Name the whole path the author wrote, such as view.data.id.
      let base: t.Node = node
      let input: Read | undefined
      while (!input && base.type === "MemberExpression" && !base.computed) {
        base = base.object
        input = read(base)
      }
      if (input) {
        if (mode !== "possible") found.push({ node, reader: input.reader })
        return
      }
      if (mode === "captured" || callable(node)) {
        for (const child of children(node)) visit(child, "captured")
        return
      }
      let certain: t.Node | undefined
      if (node.type === "LogicalExpression") certain = node.left
      else if (node.type === "ConditionalExpression") certain = node.test
      else if (node.type === "ChainExpression") return chain(node.expression, mode)
      else if (node.type === "AssignmentExpression" && /^(&&|\|\||\?\?)=$/.test(node.operator))
        certain = node.left
      for (const child of children(node))
        visit(child, certain && child !== certain ? "possible" : mode)
    }
    // Any link can short-circuit the keys and arguments after it.
    function chain(node: t.Node, mode: Mode): void {
      const next =
        node.type === "MemberExpression"
          ? node.object
          : node.type === "CallExpression"
            ? node.callee
            : node.type === "TSNonNullExpression"
              ? node.expression
              : undefined
      if (!next || read(node)) return visit(node, mode)
      for (const child of children(node)) if (child !== next) visit(child, "possible")
      chain(next, mode)
    }
    visit(root, "certain")
    return found
  }

  function cause(use: Use, seen: Set<string>): Cause | undefined {
    const input = inputs.get(use.reader)
    if (!input || seen.has(use.reader)) return
    seen.add(use.reader)
    if (input.kind === "source") return { node: use.node }
    if (input.kind === "derived") {
      for (const part of input.uses) {
        const found = cause(part, seen)
        // A named callback has its own capture to point at.
        if (found) return found.pass || input.callable ? found : { node: use.node }
      }
      return
    }
    for (const pass of passes) {
      if (pass.component !== input.component) continue
      if (input.name !== undefined && input.name !== pass.name) continue
      for (const part of pass.uses) {
        const found = cause(part, seen)
        if (found) return found.pass ? found : { node: pass.value, pass }
      }
    }
    return
  }

  return {
    uses,
    source: (reader: string) => inputs.set(reader, { kind: "source" }),
    derive: (reader: string, value: { uses: Use[]; callable: boolean }) =>
      inputs.set(reader, { kind: "derived", ...value }),
    prop: (reader: string, value: { component: t.Node; name: string | undefined }) =>
      inputs.set(reader, { kind: "prop", ...value }),
    attach: (value: t.Node) => attached.push(uses(value)),
    pass: (value: Omit<Pass, "uses">) => passes.push({ ...value, uses: uses(value.value) }),
    check() {
      for (const captures of attached) {
        const seen = new Set<string>()
        for (const use of captures) {
          const found = cause(use, seen)
          if (!found) continue
          const { node, pass } = found
          const value = text(node)
          if (!pass)
            return fail(
              node,
              `This ref captures ${value}, which can change while the element is mounted. Move the element into a component, pass a stable string or number as both key and prop, as in <Item key={id} id={id} />, and read that prop in the ref`,
            )
          const tag = text(pass.component)
          return fail(
            node,
            `A ref in ${tag} captures ${pass.name}, but ${value} can change while ${tag} is mounted. Pass the same string or number as the key, as in <${tag} key={id} ${pass.name}={id} />. For an object, pass its ID instead`,
          )
        }
      }
    },
  }
}
