import type { ESTree as t } from "vite"

import type { Write } from "./edit.js"
import type { Active, States } from "./states.js"
import { callable, children, type syntax } from "./syntax.js"

export type Transition = { file: string; pos: number; write: Write }
export type Origin = {
  states: States
  active: Active
  transitions: Transition[]
}

type Input = { source: number; path: string[]; via: number[] }
type Position = {
  owner: number
  kind: "text" | "property" | "listener" | "branch" | "list"
  inputs: (Input & { states?: readonly string[] })[]
}
type Graph = {
  actors: Map<number, Origin>
  resources: Map<number, string>
}

// A standalone field index adds about 1 KB gzip. In the budget benchmark
// the first 2x sparse speedup came from skipping 15 fields (30 read sites).
// Repeated reads of a small record can avoid just as much work.
const minSkipped = 15

// A declaration can combine several actors. Keep the path from each one
// independently, even when their types and current state names coincide.
export function bindings(tree: ReturnType<typeof syntax>, { actors, resources }: Graph) {
  const values = new Map<t.Node, Input[]>()
  const aliases = new Map<t.Node, Input>()
  function alias(node: t.Node): Input | undefined {
    if (node.type === "Identifier") return aliases.get(tree.binding(node) ?? node)
    if (node.type === "CallExpression" && actors.has(node.start))
      return { source: node.start, path: [], via: [] }
    if (node.type !== "MemberExpression" || node.computed || node.optional) return
    const base = alias(node.object)
    if (base) return { ...base, path: [...base.path, node.property.name] }
    return
  }
  const positions = new Map<number, Position>()
  const reads = new Map<number, Map<number, { name: string; end: number }>>()
  const owners = new Map<number, number>()
  function inputs(node: t.Node): Input[] {
    if (node.type === "Identifier") return values.get(tree.binding(node) ?? node) ?? []
    if (node.type === "MemberExpression" && !node.computed)
      return inputs(node.object).map((value) => ({
        ...value,
        path: [...value.path, node.property.name],
      }))
    if (node.type === "CallExpression" && resources.has(node.start))
      return [{ source: node.start, path: [], via: [] }]
    return [...new Set(children(node).flatMap(inputs))]
  }
  function position(node: t.Node, at: Omit<Position, "inputs">) {
    const deps = inputs(node)
    if (!deps.length) return
    positions.set(node.start, {
      ...at,
      inputs: deps.map((input) => {
        const states = actors.get(input.source)?.active.get(node.start)
        return states ? { ...input, states } : input
      }),
    })
  }
  function visit(node: t.Node, context: { owner: number; parent?: t.Node }) {
    const owner = callable(node) ? node.start : context.owner
    const { parent } = context
    if (node.type === "CallExpression" && actors.has(node.start)) owners.set(node.start, owner)
    // Index data reads only when the base is the original record. Method
    // calls must keep their receiver. Callback captures stay in lower().
    if (
      node.type === "MemberExpression" &&
      !node.computed &&
      !node.optional &&
      !(parent?.type === "CallExpression" && parent.callee === node) &&
      !(parent?.type === "TaggedTemplateExpression" && parent.tag === node)
    ) {
      const base = alias(node.object)
      if (
        base &&
        base.path.length === 1 &&
        base.path[0] === "data" &&
        owners.get(base.source) === owner
      ) {
        let fields = reads.get(base.source)
        if (!fields) reads.set(base.source, (fields = new Map()))
        fields.set(node.start, { name: node.property.name, end: node.end })
      }
    }
    if (node.type === "FunctionDeclaration" && node.id && node.body) {
      const deps = inputs(node.body)
      if (deps.length)
        values.set(
          node.id,
          deps.map((input) => ({ ...input, via: [...input.via, node.start] })),
        )
    }
    if (node.type === "VariableDeclaration" && node.kind === "const") {
      for (const decl of node.declarations) {
        if (!decl.init) continue
        const direct = decl.init.type === "CallExpression" && resources.has(decl.init.start)
        const deps = inputs(decl.init).map((input) =>
          direct ? input : { ...input, via: [...input.via, decl.start] },
        )
        const ref = alias(decl.init)
        if (decl.id.type === "Identifier") {
          values.set(decl.id, deps)
          if (ref) aliases.set(decl.id, ref)
        } else if (decl.id.type === "ObjectPattern")
          for (const prop of decl.id.properties) {
            if (prop.type !== "Property" || prop.computed || prop.key.type !== "Identifier")
              continue
            const name = prop.key.name
            if (ref) aliases.set(prop.value, { ...ref, path: [...ref.path, name] })
            values.set(
              prop.value,
              deps.map((input) => ({ ...input, path: [...input.path, name] })),
            )
          }
      }
    }
    if (node.type === "JSXAttribute" && node.value?.type === "JSXExpressionContainer") {
      position(node.value.expression, {
        owner,
        kind:
          node.name.type === "JSXIdentifier" && node.name.name.startsWith("on")
            ? "listener"
            : "property",
      })
    }
    if (node.type === "JSXExpressionContainer" && parent?.type !== "JSXAttribute") {
      const expr = node.expression
      const kind =
        expr.type === "CallExpression" &&
        expr.callee.type === "MemberExpression" &&
        !expr.callee.computed &&
        expr.callee.property.name === "map"
          ? "list"
          : expr.type === "ConditionalExpression" || expr.type === "LogicalExpression"
            ? "branch"
            : "text"
      position(expr, { owner, kind })
    }
    if (node.type === "IfStatement") position(node.test, { owner, kind: "branch" })
    if (node.type === "SwitchStatement") position(node.discriminant, { owner, kind: "branch" })
    for (const child of children(node)) visit(child, { parent: node, owner })
  }
  visit(tree.program, { owner: 0 })
  for (const [id, fields] of reads) {
    const writes = actors.get(id)!.transitions
    const counts = new Map<string, number>()
    for (const { name } of fields.values()) counts.set(name, (counts.get(name) ?? 0) + 1)
    const narrow = writes.some(({ write }) => {
      if (write.kind !== "fields") return false
      let names = counts.size
      let sites = fields.size
      for (const key of write.fields) {
        const count = counts.get(key)
        if (count) {
          names--
          sites -= count
        }
      }
      return names >= minSkipped || sites >= 2 * minSkipped
    })
    if (!narrow) reads.delete(id)
  }
  return { positions, reads }
}
