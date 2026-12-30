import { parseSync, Visitor, type ESTree as t } from "vite"

import { mapping } from "./map.js"

type Id = Extract<t.Node, { type: "Identifier" }>

export type Fn = t.Function | t.ArrowFunctionExpression
export function callable(node: t.Node): node is Fn {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  )
}

type Scope = { outer?: Scope; names: Map<string, Id>; functionScope?: boolean }
function declare(scope: Scope, pattern: t.Node | null) {
  if (!pattern) return
  if (pattern.type === "Identifier") scope.names.set(pattern.name, pattern)
  else if (pattern.type === "RestElement") declare(scope, pattern.argument)
  else if (pattern.type === "AssignmentPattern") declare(scope, pattern.left)
  else if (pattern.type === "ArrayPattern") {
    for (const item of pattern.elements) declare(scope, item)
  } else if (pattern.type === "ObjectPattern") {
    for (const item of pattern.properties)
      declare(scope, item.type === "Property" ? item.value : item)
  }
}

// Collect declarations before resolving any references. Even a declaration
// later in a block shadows an import for the entire block.
function lexical(program: t.Program) {
  const scopes = new Map<Id | t.JSXIdentifier, Scope>()
  const used = new Set<string>()
  let scope: Scope = { names: new Map(), functionScope: true }
  function enter() {
    scope = { outer: scope, names: new Map() }
  }
  function leave() {
    scope = scope.outer!
  }
  function parameterScope(node: Fn) {
    if (node.type === "FunctionDeclaration") declare(scope, node.id)
    enter()
    scope.functionScope = true
    if (node.type === "FunctionExpression") declare(scope, node.id)
    for (const param of node.params) declare(scope, param)
  }
  new Visitor({
    Identifier(node) {
      scopes.set(node, scope)
      used.add(node.name)
    },
    JSXIdentifier(node) {
      scopes.set(node, scope)
      used.add(node.name)
    },
    ImportDeclaration(node) {
      if (node.importKind !== "type") for (const spec of node.specifiers) declare(scope, spec.local)
    },
    VariableDeclaration(node) {
      let target = scope
      if (node.kind === "var") while (!target.functionScope && target.outer) target = target.outer
      for (const decl of node.declarations) declare(target, decl.id)
    },
    ClassDeclaration(node) {
      declare(scope, node.id)
    },
    FunctionDeclaration: parameterScope,
    "FunctionDeclaration:exit": leave,
    FunctionExpression: parameterScope,
    "FunctionExpression:exit": leave,
    ArrowFunctionExpression: parameterScope,
    "ArrowFunctionExpression:exit": leave,
    BlockStatement: enter,
    "BlockStatement:exit": leave,
    ForStatement: enter,
    "ForStatement:exit": leave,
    ForInStatement: enter,
    "ForInStatement:exit": leave,
    ForOfStatement: enter,
    "ForOfStatement:exit": leave,
    SwitchStatement: enter,
    "SwitchStatement:exit": leave,
    CatchClause(node) {
      enter()
      declare(scope, node.param)
    },
    "CatchClause:exit": leave,
  }).visit(program)

  function binding(id: Id | t.JSXIdentifier) {
    for (let frame = scopes.get(id); frame; frame = frame.outer) {
      const local = frame.names.get(id.name)
      if (local) return local
    }
    return undefined
  }
  let serial = 0
  function fresh(label: string) {
    let name = "$" + label
    while (used.has(name)) name = "$" + label + ++serial
    used.add(name)
    return name
  }
  return { binding, fresh }
}

function isNode(value: unknown): value is t.Node {
  return !!value && typeof value === "object" && "type" in value && "start" in value
}

// Traverse runtime expressions only. A property key, type or label named
// like a view must stay verbatim, including in an object shorthand.
export function children(node: t.Node) {
  const result: t.Node[] = []
  if (node.type === "ImportDeclaration" || node.type === "ExportSpecifier") return result
  if (node.type.startsWith("TS") && !("expression" in node)) return result
  for (const [key, value] of Object.entries(node)) {
    if (key === "key" && "computed" in node && !node.computed) continue
    if (key === "property" && node.type === "MemberExpression" && !node.computed) continue
    if (
      key === "label" ||
      key === "typeAnnotation" ||
      key === "typeArguments" ||
      key === "typeParameters" ||
      key === "returnType"
    )
      continue
    if (isNode(value)) result.push(value)
    else if (Array.isArray(value)) for (const item of value) if (isNode(item)) result.push(item)
  }
  return result.sort((a, b) => a.start - b.start)
}

// Index each declaration's runtime uses, plus one assignment if it has any.
function usage(program: t.Program, binding: (id: Id) => Id | undefined) {
  const uses = new Map<t.Node, Id[]>()
  const writes = new Map<t.Node, Id>()
  function assign(target: t.Node) {
    if (target.type === "Identifier") {
      const id = binding(target)
      if (id) writes.set(id, target)
    } else if (target.type === "AssignmentPattern") assign(target.left)
    else if (target.type !== "MemberExpression") children(target).forEach(assign)
  }
  function visit(node: t.Node) {
    if (node.type === "MetaProperty") return
    if (node.type === "Identifier") {
      const id = binding(node)
      if (!id || id === node) return
      const sites = uses.get(id)
      if (sites) sites.push(node)
      else uses.set(id, [node])
      return
    }
    if (node.type === "AssignmentExpression") assign(node.left)
    else if (node.type === "UpdateExpression") assign(node.argument)
    else if (
      (node.type === "ForInStatement" || node.type === "ForOfStatement") &&
      node.left.type !== "VariableDeclaration"
    )
      assign(node.left)
    children(node).forEach(visit)
  }
  visit(program)
  return { uses, writes }
}

export function syntax(code: string, file: string) {
  function fail(at: { start: number }, message: string): never {
    const lines = code.slice(0, at.start).split("\n")
    const row = lines.length
    const column = lines.at(-1)!.length
    throw new Error(
      `${file}:${row}:${column + 1} ${message}\n> ${row} | ${code.split("\n")[row - 1]}\n${" ".repeat(column + String(row).length + 5)}^`,
    )
  }
  const { program, errors } = parseSync(file, code, {
    lang: file.endsWith(".tsx") ? "tsx" : "ts",
    preserveParens: false,
  })
  const error = errors[0]
  if (error) fail(error.labels[0] ?? program, error.message)
  const { binding, fresh } = lexical(program)
  let index: ReturnType<typeof usage> | undefined
  function references() {
    return (index ??= usage(program, binding))
  }
  const edits = new Map<t.Node, string>()
  function text(node: t.Node) {
    return code.slice(node.start, node.end)
  }
  const { mark, finish } = mapping(code, file)
  function print(node: t.Node, mapped = true): string {
    const edit = edits.get(node)
    if (edit !== undefined) return edit
    let pos = node.start
    let result = ""
    for (const child of children(node)) {
      result += code.slice(pos, child.start)
      if (node.type === "Property" && node.shorthand && edits.has(child))
        result += text(child) + ": "
      if (mapped) result += mark(child.start, !edits.has(child))
      result += print(child, mapped)
      if (mapped) result += mark(child.end, true)
      pos = child.end
    }
    return result + code.slice(pos, node.end)
  }
  return { program, fail, text, print, edits, binding, fresh, mark, finish, references }
}
