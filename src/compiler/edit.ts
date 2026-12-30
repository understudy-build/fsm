import type { ESTree as t } from "vite"

import { children, type Fn, type syntax } from "./syntax.js"

type Context = Pick<ReturnType<typeof syntax>, "binding" | "edits" | "print"> & {
  helper: (name: string) => string
  fields?: boolean
}

export type Write = { target: number; before: string } & (
  | { kind: "key"; key: string }
  | { kind: "fields"; fields: string[] }
)

// A mapper may be named, imported or inline. Never evaluate an expression
// twice to capture the old value, key or result.
export function write(fn: Fn, binding: Context["binding"]): Write | undefined {
  const [before, parameter] = fn.params
  if (fn.async || fn.generator || !fn.body || before?.type !== "Identifier") return
  const source = before
  function is(node: t.Node | null | undefined, id: t.Node) {
    return node?.type === "Identifier" && binding(node) === id
  }
  function clone(node: t.Node, name: string) {
    return (
      node.type === "NewExpression" &&
      node.callee.type === "Identifier" &&
      node.callee.name === name &&
      !binding(node.callee) &&
      node.arguments.length === 1 &&
      is(node.arguments[0], source)
    )
  }
  function call(node: t.Node, name: string) {
    if (
      parameter?.type === "Identifier" &&
      node.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      !node.callee.computed &&
      node.callee.property.name === name &&
      node.arguments.length === (name === "set" ? 2 : 1) &&
      is(node.arguments[0], parameter)
    )
      return node.callee.object
    return undefined
  }
  let result: t.Node = fn.body
  if (result.type === "BlockStatement") {
    const [create, mutate, exit] = result.body
    if (result.body.length === 1 && create?.type === "ReturnStatement" && create.argument)
      result = create.argument
    else {
      if (
        result.body.length !== 3 ||
        create?.type !== "VariableDeclaration" ||
        create.kind !== "const" ||
        create.declarations.length !== 1 ||
        exit?.type !== "ReturnStatement" ||
        !exit.argument ||
        parameter?.type !== "Identifier"
      )
        return
      const { id, init } = create.declarations[0]!
      if (!init || id.type !== "Identifier" || !is(exit.argument, id)) return
      const set = clone(init, "Set")
      if (!set && !clone(init, "Map")) return
      if (mutate?.type === "ExpressionStatement") {
        const expression = mutate.expression
        if (!is(call(expression, "delete"), id) && !is(call(expression, set ? "add" : "set"), id))
          return
        // The copy must never escape or receive a second edit in the value.
        function escapes(node: t.Node): boolean {
          return (
            is(node, id) ||
            node.type === "AssignmentExpression" ||
            node.type === "UpdateExpression" ||
            (node.type === "Identifier" && node.name === "eval") ||
            children(node).some(escapes)
          )
        }
        if (expression.type === "CallExpression" && expression.arguments.some(escapes)) return
      } else if (
        !set ||
        mutate?.type !== "IfStatement" ||
        mutate.alternate ||
        mutate.test.type !== "UnaryExpression" ||
        mutate.test.operator !== "!" ||
        mutate.consequent.type !== "ExpressionStatement" ||
        !is(call(mutate.test.argument, "delete"), id) ||
        !is(call(mutate.consequent.expression, "add"), id)
      )
        return
      return { kind: "key", before: source.name, key: parameter.name, target: exit.argument.start }
    }
  }
  if (result.type === "ObjectExpression") {
    const [spread, ...rest] = result.properties
    if (spread?.type !== "SpreadElement" || !is(spread.argument, source) || !rest.length) return
    const fields = new Set<string>()
    for (const prop of rest) {
      if (
        prop.type !== "Property" ||
        prop.kind !== "init" ||
        prop.computed ||
        prop.key.type !== "Identifier" ||
        prop.key.name === "__proto__"
      )
        return
      fields.add(prop.key.name)
    }
    return { kind: "fields", before: source.name, fields: [...fields], target: result.start }
  }
  if (parameter?.type !== "Identifier") return
  const map = call(result, "set")
  const set = call(result, "add")
  if (!(map && clone(map, "Map")) && !(set && clone(set, "Set"))) return
  return { kind: "key", before: source.name, key: parameter.name, target: result.start }
}

export function edit(fn: Fn, context: Context) {
  const { binding, helper, edits, print } = context
  const change = write(fn, binding)
  if (!change || !fn.body) return
  if (change.kind === "fields" && !context.fields) return
  const body = fn.body
  const exit = body.type === "BlockStatement" ? body.body.at(-1) : undefined
  const value = exit?.type === "ReturnStatement" ? exit.argument : body
  if (!value || value.start !== change.target) return
  const call =
    change.kind === "fields"
      ? helper("update") + "(" + change.before + ",{fields:" + JSON.stringify(change.fields)
      : helper("edit") + "(" + change.before + ",{key:" + change.key
  edits.set(value, call + ",next:" + print(value) + "})")
}
