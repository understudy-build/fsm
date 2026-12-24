import type {
  CallExpression as Call,
  ObjectLiteralExpression as ObjectLiteral,
  StringLiteral as Literal,
} from "typescript/ast"

import type { Compiler, Node, SourceFile, Syntax } from "./compiler.js"

// This file and write.ts are the only code that knows how a machine is written. Everything it says
// is compared with a compiled machine before it is used, so a form it does not know stays read-only.

export type Property = ObjectLiteral["properties"][number]
export type { ObjectLiteral }

/** A string that names a state, with the state or group it means. */
export type Mention = {
  readonly literal: Literal
  readonly path: string
  /** The constants it was read through. */
  readonly via: readonly string[]
}
export type Arrow = {
  readonly event: string
  readonly kind: "enter" | "stay"
  /** The state it leads to, or undefined to stay. */
  readonly to?: string
  readonly mention?: Mention
  /** A bare state name needs wrapping in `to` if an edit makes it a self transition. */
  readonly bare?: boolean
  /** Why its destination cannot change. */
  readonly fixed?: string
}
/** One property of a row: an event, or work with its replies. */
export type Cell = {
  readonly name: string
  readonly property: Property
  readonly arrows: readonly Arrow[]
  /** Not every destination could be read. */
  readonly partial?: string
  /** The children it starts, when they have names of their own. */
  readonly members?: readonly string[]
}
export type Row = {
  /** The name that the machine reports. */
  readonly path: string
  readonly property: Property
  readonly table: ObjectLiteral
  /** The events of the row, when they are written in place. */
  readonly body?: ObjectLiteral
  /** A declaration without events, such as `f.discard`, `f.data<T>` or a shared schema. */
  readonly bare?: { readonly value: Node; readonly shorthand: boolean; readonly on: string }
  readonly cells: readonly Cell[]
  /** Why its events cannot change, or are not all known. */
  readonly fixed?: string
  readonly partial?: string
  readonly rows?: Rows
  readonly scope: Scope
}
export type Rows = {
  readonly list: readonly Row[]
  /** States that could not be read. */
  readonly partial?: string
}
export type Scope = { readonly prefix: string; readonly resolve: (name: string) => string }
export type Found = {
  readonly source: SourceFile
  /** The whole call. */
  readonly call: Node
  readonly name: string
  readonly initial?: Mention
  readonly rows: Rows
  readonly mentions: readonly Mention[]
  /** A contract lists the states and events in a type. */
  readonly contract: boolean
  /** How this file calls `to`, when it can. */
  readonly to?: string
  /** The state that a name enters, for a group. */
  readonly land: (path: string) => string
}

export const lineOf = ({ text }: { readonly text: string }, at: number) =>
  text.slice(0, at).split("\n").length

/** Every call in a file that could declare a machine. */
export function read(compiler: Compiler, source: SourceFile): Found[] {
  const found: Found[] = []
  const { is } = compiler
  function visit(node: Node) {
    if (is.isCallExpression(node) && calleeOf(is, node) === "machine" && node.arguments.length)
      found.push(...machine(is, source, node))
    node.forEachChild((child) => void visit(child))
  }
  visit(source)
  return found
}

/** Read the same name in `f.data<T>` and `data<T>`, or in a call. */
function reference(is: Syntax, expression: Node): string | undefined {
  if (is.isIdentifier(expression)) return expression.text
  if (is.isPropertyAccessExpression(expression)) return expression.name.text
  return undefined
}

function calleeOf(is: Syntax, { expression }: Call): string | undefined {
  return is.isCallExpression(expression) && !expression.arguments.length
    ? calleeOf(is, expression)
    : reference(is, expression)
}

function strip(is: Syntax, node: Node): Node {
  return is.isAsExpression(node) ||
    is.isSatisfiesExpression(node) ||
    is.isParenthesizedExpression(node)
    ? strip(is, node.expression)
    : node
}

const keyOf = (is: Syntax, property: Node) =>
  (is.isPropertyAssignment(property) || is.isShorthandPropertyAssignment(property)) &&
  (is.isIdentifier(property.name) || is.isStringLiteral(property.name))
    ? property.name.text
    : undefined

function machine(is: Syntax, source: SourceFile, call: Call): Found[] {
  const line = (node: Node) => lineOf(source, node.getStart(source))
  const mentions: Mention[] = []
  const uses = usage(is, source)
  const factory = callRoot(is, call)
  const helper = is.isPropertyAccessExpression(factory)
    ? (name: string) => factory.getText(source).replace(/machine$/, name)
    : namedHelper(is, source)
  const to = helper("to")
  const on = helper("on")
  const discard = helper("discard")

  /** The value of a constant of this file, followed through its name. */
  function follow(node: Node): Followed | undefined {
    const inner = strip(is, node)
    if (!is.isIdentifier(inner) || inner.text === discard) return { node: inner, via: [] }
    const declaration = declared(is, inner)
    const value = declaration && is.isVariableDeclaration(declaration) && declaration.initializer
    if (!value) return undefined
    const next = follow(value)
    return (
      next && {
        node: next.node,
        via: [inner.text, ...next.via],
        shared: `It is written in \`${inner.text}\`${uses(inner.text) > 1 ? ", which serves other places too" : ""}`,
      }
    )
  }
  const unknown = (node: Node) =>
    `The diagram cannot read \`${node.getText(source).replace(/\s+/g, " ").slice(0, 40)}\``
  const spread = (object: ObjectLiteral) =>
    object.properties.some((item) => keyOf(is, item) === undefined) ? unknown(object) : undefined

  function propertyOf(object: ObjectLiteral, name: string) {
    const property = object.properties.find((item) => keyOf(is, item) === name)
    return property && valueOf(is, property)
  }

  function mention(literal: Literal, scope: Scope, via: readonly string[] = []): Mention {
    const made = { literal, path: scope.resolve(literal.text), via }
    mentions.push(made)
    return made
  }

  /** The destinations of an event, in the order the machine tries them. */
  function choice(
    value: Node,
    { event, scope, from }: { event: string; scope: Scope; from: Origin },
  ): { arrows: Arrow[]; partial?: string } {
    const found = follow(value)
    if (!found) return { arrows: [], partial: unknown(value) }
    const { node } = found
    const origin = through(from, found)
    const { shared: fixed, via } = origin
    if (is.isArrayLiteralExpression(node)) {
      const parts = node.elements.map((item) => choice(item, { event, scope, from: origin }))
      const partial = parts.find((part) => part.partial)?.partial
      return { arrows: parts.flatMap(({ arrows }) => arrows), ...(partial && { partial }) }
    }
    let target: Node | undefined
    if (is.isStringLiteral(node)) target = node
    else if (is.isObjectLiteralExpression(node) && !spread(node)) target = propertyOf(node, "to")
    else if (is.isCallExpression(node)) {
      const callee = calleeOf(is, node)
      if (callee === "stay")
        return {
          arrows: [
            {
              event,
              kind: "stay",
              fixed: fixed ?? "It updates the state in place, with no destination",
            },
          ],
        }
      if (callee === "to") target = node.arguments[0]
    }
    if (target && is.isStringLiteral(target)) {
      const to = mention(target, scope, via)
      const bare = target === node
      return {
        arrows: [{ event, kind: "enter", to: to.path, mention: to, bare, ...(fixed && { fixed }) }],
      }
    }
    return { arrows: [], partial: unknown(node) }
  }

  /** The replies of a task, a stream, a timer, a rule or a child. */
  function work(
    node: Call,
    { name, scope, from }: { name: string; scope: Scope; from: Origin },
  ): Pick<Cell, "arrows" | "partial" | "members"> | undefined {
    const factory = is.isIdentifier(node.expression) ? follow(node.expression)?.node : undefined
    const callee =
      factory && is.isCallExpression(factory) ? calleeOf(is, factory) : calleeOf(is, node)
    const args = node.arguments
    const reply = (suffix: string, value: Node | undefined) =>
      value ? [choice(value, { event: `${name}.${suffix}`, scope, from })] : []
    const join = (parts: ReturnType<typeof choice>[], rest?: string) => {
      const partial = rest ?? parts.find((part) => part.partial)?.partial
      return { arrows: parts.flatMap(({ arrows }) => arrows), ...(partial && { partial }) }
    }
    const [first, second] = args
    if (callee === undefined) return undefined
    switch (callee) {
      case "after":
      case "deadline":
      case "debounce": {
        const spec = second && strip(is, second)
        const next = spec && is.isObjectLiteralExpression(spec) ? propertyOf(spec, "next") : second
        return join(reply("after", next), next ? undefined : unknown(node))
      }
      case "when":
        return join(reply("when", second), second ? undefined : unknown(node))
      case "join": {
        const parts = first && strip(is, first)
        const members =
          parts && is.isObjectLiteralExpression(parts)
            ? parts.properties.flatMap((item) => keyOf(is, item) ?? [])
            : []
        return { ...join(reply("done", second), second ? undefined : unknown(node)), members }
      }
      case "child": {
        if (!second) return { arrows: [] }
        const spec = strip(is, second)
        if (!is.isObjectLiteralExpression(spec)) return { arrows: [], partial: unknown(second) }
        const value = propertyOf(spec, "done")
        if (!value) return join([], spread(spec))
        const done = strip(is, value)
        if (!is.isObjectLiteralExpression(done)) return { arrows: [], partial: unknown(value) }
        return join(
          done.properties.flatMap((item) => {
            const label = keyOf(is, item)
            return label === undefined ? [] : reply("done." + label, valueOf(is, item))
          }),
          spread(done),
        )
      }
      case "run":
      case "task":
      case "resource":
      case "batch":
      case "watch": {
        const last = args.at(-1)
        const spec = last && strip(is, last)
        if (!spec || !is.isObjectLiteralExpression(spec))
          return { arrows: [], partial: unknown(node) }
        const match = propertyOf(spec, "match")
        const cases = match && strip(is, match)
        const suffix = callee === "watch" ? "each" : "done"
        return join(
          [
            ...reply("each", propertyOf(spec, "each")),
            ...reply("done", propertyOf(spec, "done")),
            ...(cases && is.isObjectLiteralExpression(cases)
              ? cases.properties.flatMap((item) => reply(suffix, valueOf(is, item)))
              : []),
            ...reply("fail", propertyOf(spec, "fail")),
          ],
          spread(spec) ??
            (cases && (!is.isObjectLiteralExpression(cases) || spread(cases))
              ? unknown(cases)
              : undefined),
        )
      }
      default:
        return undefined
    }
  }

  function cell(property: Property, name: string, scope: Scope, from: Origin): Cell {
    const value = valueOf(is, property)!
    const found = follow(value)
    const read =
      (found &&
        is.isCallExpression(found.node) &&
        work(found.node, { name, scope, from: through(from, found) })) ||
      choice(value, { event: name, scope, from })
    return { name, property, ...read }
  }

  function cells(body: ObjectLiteral, scope: Scope, from: Origin): Pick<Row, "cells" | "partial"> {
    const list: Cell[] = []
    let partial: string | undefined
    for (const property of body.properties) {
      const name = keyOf(is, property)
      if (name !== undefined) list.push(cell(property, name, scope, from))
      else
        partial ??= `Some events come from \`${property.getText(source).slice(0, 40)}\` on line ${line(property)}`
    }
    return { cells: list, ...(partial && { partial }) }
  }

  function row(property: Property, name: string, { table, scope, from }: Container): Row {
    const path = scope.prefix + name
    const base = { path, property, table, scope }
    const value = valueOf(is, property)!
    const found = follow(value)
    if (!found) return { ...base, cells: [], ...locked(unknown(value)) }
    const { node } = found
    const origin = through(from, found)
    const fixed = origin.shared && { fixed: origin.shared }
    if (is.isObjectLiteralExpression(node))
      return { ...base, body: node, ...cells(node, scope, origin), ...fixed }
    if (
      node.getText(source) === discard ||
      (is.isExpressionWithTypeArguments(node) && reference(is, node.expression) === "data") ||
      (is.isCallExpression(node) &&
        ["schema", "returns"].includes(calleeOf(is, node) ?? "") &&
        node.arguments.length === 1)
    ) {
      if (!on)
        return { ...base, cells: [], fixed: "Import `on` alongside `machine` to add an event" }
      // Wrap only this occurrence. The declaration itself can serve any number of rows.
      return {
        ...base,
        bare: { value, shorthand: is.isShorthandPropertyAssignment(property), on },
        cells: [],
        ...(from.shared && { fixed: from.shared }),
      }
    }
    if (!is.isCallExpression(node)) return { ...base, cells: [], ...locked(unknown(value)) }
    const callee = calleeOf(is, node)
    const [first, second] = node.arguments
    if (callee === "group" && first) {
      const common = second && strip(is, second)
      const states = strip(is, first)
      return {
        ...base,
        rows: rows(states, scope, origin),
        ...(!common
          ? { cells: [], fixed: "The group shares no events yet. Add the first one in the source" }
          : is.isObjectLiteralExpression(common)
            ? { body: common, ...cells(common, scope, origin), ...fixed }
            : { cells: [], ...locked(unknown(common)) }),
      }
    }
    // nest("initial", { ... })({ ... })
    if (is.isCallExpression(node.expression) && calleeOf(is, node.expression) === "nest") {
      const [entry, states] = node.expression.arguments
      const table = states && strip(is, states)
      const names =
        table && is.isObjectLiteralExpression(table)
          ? new Set(table.properties.map((item) => keyOf(is, item)))
          : new Set()
      const inner: Scope = {
        prefix: path + ".",
        resolve: (name) => (names.has(name) ? `${path}.${name}` : scope.resolve(name)),
      }
      if (entry && is.isStringLiteral(entry))
        entries.set(path, mention(entry, inner, origin.via).path)
      const common = first && strip(is, first)
      return {
        ...base,
        rows: table ? rows(table, inner, origin) : { list: [], partial: unknown(node) },
        ...(!common
          ? { cells: [], fixed: "The group shares no events yet. Add the first one in the source" }
          : is.isObjectLiteralExpression(common)
            ? { body: common, ...cells(common, inner, origin), ...fixed }
            : { cells: [], ...locked(unknown(common)) }),
      }
    }
    if (callee === "parallel")
      return { ...base, cells: [], ...locked("Its events belong to the machines of its regions") }
    const regions =
      is.isCallExpression(node.expression) && calleeOf(is, node.expression) === "parallel"
    const events = callee === "on" ? second : regions ? first : undefined
    const body = events && strip(is, events)
    if (!body || !is.isObjectLiteralExpression(body))
      return { ...base, cells: [], ...locked(unknown(value)) }
    const own = cells(body, scope, origin)
    return {
      ...base,
      body,
      ...own,
      ...(regions && { partial: "Some events belong to the machines of its regions" }),
      ...fixed,
    }
  }
  const locked = (why: string) => ({ fixed: why, partial: why })

  function rows(value: Node, scope: Scope, from: Origin): Rows {
    const found = follow(value)
    if (!found || !is.isObjectLiteralExpression(found.node))
      return { list: [], partial: unknown(value) }
    const table = found.node
    const origin = through(from, found)
    let partial: string | undefined
    const list = table.properties.flatMap((property) => {
      const name = keyOf(is, property)
      if (name !== undefined) return [row(property, name, { table, scope, from: origin })]
      partial ??= unknown(property)
      return []
    })
    return { list, ...(partial && { partial }) }
  }

  const entries = new Map<string, string>()
  const contract = is.isCallExpression(call.expression)
  let [initial, states]: readonly (Node | undefined)[] = call.arguments
  if (!states) {
    const definition = strip(is, initial!)
    if (!is.isObjectLiteralExpression(definition)) return []
    initial = propertyOf(definition, "initial")
    states = propertyOf(definition, "states")
    const starts = propertyOf(definition, "starts")
    if (starts && is.isArrayLiteralExpression(starts))
      for (const item of starts.elements) if (is.isStringLiteral(item)) mention(item, root)
  }
  if (!initial || !states) return []
  const start = strip(is, initial)
  const named = is.isObjectLiteralExpression(start) ? propertyOf(start, "state") : start
  const entry = named && is.isStringLiteral(named) ? mention(named, root) : undefined
  const table = rows(states, root, { via: [] })

  /** A group stands for the state it starts in. */
  const land = (path: string): string => {
    const next = entries.get(path)
    return next === undefined ? path : land(next)
  }
  const settle = (item: Row): Row => ({
    ...item,
    cells: item.cells.map((cell) => ({
      ...cell,
      arrows: cell.arrows.map((arrow) =>
        arrow.to === undefined ? arrow : { ...arrow, to: land(arrow.to) },
      ),
    })),
    ...(item.rows && { rows: { ...item.rows, list: item.rows.list.map(settle) } }),
  })
  return [
    {
      source,
      call,
      name: nameOf(is, call) ?? "machine",
      ...(entry && { initial: { ...entry, path: land(entry.path) } }),
      rows: { ...table, list: table.list.map(settle) },
      mentions,
      contract,
      ...(to && { to }),
      land,
    },
  ]
}

type Origin = {
  /** Why what was read through a constant cannot change here. */
  readonly shared?: string
  readonly via: readonly string[]
}
type Followed = Origin & { readonly node: Node }
type Container = { readonly table: ObjectLiteral; readonly scope: Scope; readonly from: Origin }

const through = (from: Origin, { shared, via }: Followed): Origin => ({
  via: [...from.via, ...via],
  ...((from.shared ?? shared) && { shared: (from.shared ?? shared)! }),
})

const root: Scope = { prefix: "", resolve: (name) => name }
/** Never generate a call to a same-named import from another package. */
function namedHelper(is: Syntax, source: SourceFile) {
  const modules = new Map<string, string>()
  for (const statement of source.statements) {
    if (!is.isImportDeclaration(statement) || !is.isStringLiteral(statement.moduleSpecifier))
      continue
    const clause = statement.importClause
    const names = clause?.namedBindings
    if (!names || clause.phaseModifier || !is.isNamedImports(names)) continue
    for (const item of names.elements)
      if (!item.isTypeOnly && !item.propertyName)
        modules.set(item.name.text, statement.moduleSpecifier.text)
  }
  const from = modules.get("machine")
  return (name: string) => (from && modules.get(name) === from ? name : undefined)
}
const callRoot = (is: Syntax, { expression }: Call): Node =>
  is.isCallExpression(expression) ? callRoot(is, expression) : expression

function valueOf(is: Syntax, property: Property): Node | undefined {
  if (is.isPropertyAssignment(property)) return property.initializer
  return is.isShorthandPropertyAssignment(property) ? property.name : undefined
}

/** The name that a machine has in its file: a constant, a property or a function around it. */
function nameOf(is: Syntax, node: Node): string | undefined {
  for (let at: Node | undefined = node.parent; at; at = at.parent) {
    if (is.isVariableDeclaration(at) && is.isIdentifier(at.name)) return at.name.text
    if (is.isPropertyAssignment(at)) return keyOf(is, at)
  }
  return undefined
}

/** The constant that a name refers to. A parameter or an import hides what is above it. */
function declared(is: Syntax, name: Node & { readonly text: string }): Node | undefined {
  for (let at: Node | undefined = name.parent; at; at = at.parent) {
    const { parameters, statements } = at as Node & {
      readonly parameters?: readonly { readonly name: Node }[]
      readonly statements?: readonly Node[]
    }
    if (parameters?.some((item) => is.isIdentifier(item.name) && item.name.text === name.text))
      return undefined
    for (const statement of statements ?? [])
      if (is.isVariableStatement(statement))
        for (const item of statement.declarationList.declarations)
          if (is.isIdentifier(item.name) && item.name.text === name.text)
            return /^\s*(export\s+)?const\b/.test(statement.getText()) ? item : undefined
  }
  return undefined
}

/** How many times a file reads a name, its declaration aside. An export can be read anywhere. */
function usage(is: Syntax, source: SourceFile) {
  const counts = new Map<string, number>()
  function visit(node: Node) {
    if (is.isIdentifier(node)) counts.set(node.text, (counts.get(node.text) ?? 0) + 1)
    node.forEachChild((child) => void visit(child))
  }
  visit(source)
  return (name: string) => (counts.get(name) ?? 1) - 1
}
