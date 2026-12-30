import type { ESTree as t } from "vite"

type Context = {
  binding: (node: Extract<t.Node, { type: "Identifier" }>) => t.Node | undefined
  helper: (name: string) => string
  edits: Map<t.Node, string>
  print: (node: t.Node) => string
}

// Prove exactly one key on a fresh copy. The two parameters must be the
// actual old collection and key, and the copy cannot escape before return.
export function edit(fn: t.ArrowFunctionExpression, { binding, helper, edits, print }: Context) {
  const [before, key] = fn.params
  if (fn.async || before?.type !== "Identifier" || key?.type !== "Identifier") return
  const source = before,
    parameter = key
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
    // const next = new Set(before)
    // if (!next.delete(key)) next.add(key)
    // return next
    const [create, toggle, exit] = result.body
    if (
      result.body.length !== 3 ||
      create?.type !== "VariableDeclaration" ||
      create.kind !== "const" ||
      create.declarations.length !== 1 ||
      toggle?.type !== "IfStatement" ||
      toggle.alternate ||
      toggle.test.type !== "UnaryExpression" ||
      toggle.test.operator !== "!" ||
      toggle.consequent.type !== "ExpressionStatement" ||
      exit?.type !== "ReturnStatement" ||
      !exit.argument
    )
      return
    const { id, init } = create.declarations[0]!
    if (
      !init ||
      !clone(init, "Set") ||
      !is(call(toggle.test.argument, "delete"), id) ||
      !is(call(toggle.consequent.expression, "add"), id) ||
      !is(exit.argument, id)
    )
      return
    result = exit.argument
  } else {
    const map = call(result, "set")
    const set = call(result, "add")
    if (!(map && clone(map, "Map")) && !(set && clone(set, "Set"))) return
  }
  edits.set(result, `${helper("edit")}(${before.name},{key:${key.name},next:${print(result)}})`)
}
