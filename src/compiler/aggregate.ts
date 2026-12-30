import type { ESTree as t } from "vite"

// Only public, static fields identify the same key across two callbacks.
// The parameter name and the spelling of the source expression can differ.
function path(node: t.Node) {
  let fields = ""
  while (node.type === "MemberExpression" && !node.computed && !node.optional) {
    if (node.property.type !== "Identifier") return
    fields = "." + node.property.name + fields
    node = node.object
  }
  return node.type === "Identifier" ? { root: node.name, fields } : undefined
}

export function access(node: t.Node) {
  if (node.type === "MemberExpression" && node.computed && !node.optional)
    return { table: node.object, key: node.property, method: "index" } as const
  if (
    node.type !== "CallExpression" ||
    node.optional ||
    node.callee.type !== "MemberExpression" ||
    node.callee.computed ||
    node.callee.property.type !== "Identifier" ||
    node.callee.optional ||
    node.arguments.length !== 1
  )
    return
  const method = node.callee.property.name
  if (method === "get" || method === "has")
    return { table: node.callee.object, key: node.arguments[0]!, method } as const
  return undefined
}

type Lookup = NonNullable<ReturnType<typeof access>>

// A cached contribution must depend only on this item and one indexed
// value. No captured scalars, other rows, callback index or opaque calls.
// Keep a lookup behind a short circuit in the original expression.
function contribution(expr: t.Node, item: string) {
  let input: (Lookup & { node: t.Node; path: string }) | undefined
  function visit(node: t.Node, eager: boolean): boolean {
    if (node.type === "TSNonNullExpression" || node.type === "TSAsExpression")
      return visit(node.expression, eager)
    if (node.type === "Literal") return typeof node.value === "number"
    if (node.type === "UnaryExpression" && node.operator === "!") return visit(node.argument, eager)
    if (node.type === "LogicalExpression")
      return visit(node.left, eager) && visit(node.right, false)
    if (node.type === "BinaryExpression") {
      return (
        ["+", "-", "*", "/", "%", "<", "<=", ">", ">=", "===", "!=="].includes(node.operator) &&
        visit(node.left, eager) &&
        visit(node.right, eager)
      )
    }
    const lookup = access(node)
    if (!lookup) return path(node)?.root === item
    const key = path(lookup.key)
    if (!eager || input || key?.root !== item || !path(lookup.table)) return false
    input = { ...lookup, node, path: key.fields }
    return true
  }
  return visit(expr, true) ? input : undefined
}

type Context = {
  selector: (node: t.Node) => { get: string; live: boolean }
  helper: (name: string) => string
  fresh: (name: string) => string
  text: (node: t.Node) => string
  site: ((node: t.Node) => string) | undefined
  fallback: string
}

export function aggregate(
  expr: t.Node,
  { selector, helper, fresh, text, fallback, site }: Context,
) {
  const count =
    expr.type === "MemberExpression" &&
    !expr.computed &&
    !expr.optional &&
    expr.property.name === "length"
  const call = count ? expr.object : expr
  const method = count ? "filter" : "reduce"
  if (
    call.type !== "CallExpression" ||
    call.optional ||
    call.callee.type !== "MemberExpression" ||
    call.callee.computed ||
    call.callee.property.type !== "Identifier" ||
    call.callee.optional ||
    call.callee.property.name !== method ||
    !path(call.callee.object) ||
    call.arguments.length !== (count ? 1 : 2)
  )
    return
  const fn = call.arguments[0]
  if (fn?.type !== "ArrowFunctionExpression" || fn.async || fn.params.length !== (count ? 1 : 2))
    return
  const item = fn.params.at(-1)!
  if (item.type !== "Identifier") return
  let term = fn.body
  if (!count) {
    const initial = call.arguments[1]!
    const acc = fn.params[0]!
    if (
      initial.type !== "Literal" ||
      initial.value !== 0 ||
      acc.type !== "Identifier" ||
      term.type !== "BinaryExpression" ||
      term.operator !== "+" ||
      term.left.type !== "Identifier" ||
      term.left.name !== acc.name
    )
      return
    term = term.right
  }
  const input = contribution(term, item.name)
  if (!input) return
  const table = selector(input.table)
  if (!table.live) return
  const key = text(input.key)
  const membership = input.method === "index" ? "" : `path:${JSON.stringify(input.path)},`
  const value = fresh("value")
  const index = fresh("table")
  const read = input.method === "index" ? "[k]" : `.${input.method}(k)`
  const original = text(term)
  const amount =
    original.slice(0, input.node.start - term.start) +
    value +
    original.slice(input.node.end - term.start)
  return `${helper("aggregate")}(${selector(call.callee.object).get},{
    ${site ? "site:" + site(expr) + "," : ""}operation:"${method}",fallback:${fallback},
    table:${table.get},${membership}key:${item.name}=>(${key}),method:"${input.method}",select:(${index},k)=>${index}${read},
    amount:(${item.name},${value})=>(${amount})${count ? "?1:0" : ""}
  })`
}
