import * as ts from "tsrs/ast"
import { TypeFlags, type Checker, type Symbol } from "tsrs/sync"

import { callable, implementation, owner, unwrap, type Site } from "./calls.js"
import { routes } from "./flow.js"

export type Diagnostic = { level: "warning" | "error"; message: string; pos: number }

// Each case has a literal state and its own send type. An unavailable
// action is an optional never, so looking at property names alone is wrong.
function cases(call: ts.CallExpression, checker: Checker) {
  const view = checker.getTypeAtLocation(call)
  const actions = new Map<string, Set<string>>()
  for (const part of view.isUnionType() ? view.getTypes() : [view]) {
    const state = checker.getTypeOfPropertyOfType(part, "state")
    const send = checker.getTypeOfPropertyOfType(part, "send")
    if (!state?.isStringLiteralType() || !send) return
    const available = new Set<string>()
    const methods = send.getProperties()
    const types = checker.getTypeOfSymbol(methods)
    for (const [index, method] of methods.entries()) {
      if (!(types[index]!.flags & (TypeFlags.Undefined | TypeFlags.Never)))
        available.add(method.name)
    }
    actions.set(state.value, available)
  }
  return actions
}

type Reference = "view" | "state" | "send" | { action: string } | Map<string, Reference>

function member(input: Reference | undefined, name: string): Reference | undefined {
  if (input === "view" && (name === "state" || name === "send")) return name
  if (input === "send") return { action: name }
  if (input instanceof Map) return input.get(name)
  return undefined
}

function nameOf(node: ts.Node) {
  return ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : undefined
}

function renders(node: ts.Node): boolean {
  node = unwrap(node)
  if (ts.isReturnStatement(node)) return !!node.expression && renders(node.expression)
  if (ts.isBlock(node)) {
    const last = node.statements.at(-1)
    return !!last && renders(last)
  }
  if (ts.isJsxFragment(node)) return node.children.some(renders)
  if (ts.isJsxText(node)) return !!node.text.trim()
  if (ts.isJsxExpression(node)) return !!node.expression && renders(node.expression)
  if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
    const tag = ts.isJsxElement(node) ? node.openingElement : node
    if (
      ts.isIdentifier(tag.tagName) &&
      /^[a-z]/.test(tag.tagName.text) &&
      !tag.attributes.properties.length
    )
      return ts.isJsxElement(node) && node.children.some(renders)
  }
  return (
    node.kind !== ts.SyntaxKind.NullKeyword &&
    node.kind !== ts.SyntaxKind.FalseKeyword &&
    !(ts.isStringLiteral(node) && node.text === "") &&
    !(ts.isIdentifier(node) && node.text === "undefined")
  )
}

export type Active = Map<number, readonly string[]>
export type States = Map<string, Set<string>>

type Origin = {
  binding: ts.VariableDeclaration
  body: ts.Node
  actions: States
  locations: Active
  checker: Checker
}

// Start a fresh trace for each binding and each invocation of a child.
// The same child may receive views of the same type from different actors.
function trace({ binding, body, actions, locations, checker }: Origin) {
  const evidence = new Map<string, string>()
  const states = [...actions.keys()]
  const visiting = new Set<ts.Node>()
  const unknown = new Map<string, ts.Node>()
  function opaque(node: ts.Node, active: string[]) {
    for (const key of active) if (!unknown.has(key)) unknown.set(key, node)
  }
  function record(node: ts.Node, active: string[]) {
    if (node.getSourceFile() !== binding.getSourceFile()) return
    const pos = node.getStart()
    const previous = locations.get(pos)
    locations.set(
      pos,
      previous && previous !== active ? [...new Set([...previous, ...active])] : active,
    )
  }

  function scope(
    root: ts.Node,
    params: { inputs: Map<ts.BindingName, Reference>; active: string[] },
  ) {
    // Resolve every use in one request. A separate tsrs round trip for
    // each identifier makes even small templates expensive across many routes.
    const uses: ts.Identifier[] = []
    function collect(node: ts.Node) {
      if (ts.isIdentifier(node)) uses.push(node)
      else if (!callable(node) && !ts.isTypeNode(node)) node.forEachChild(collect)
    }
    for (const name of params.inputs.keys()) collect(name)
    collect(root)
    const symbols = checker.getSymbolAtLocation(uses)
    const resolved = new Map(uses.map((node, i) => [node, symbols[i]]))
    const refs = new Map<Symbol, Reference>()
    const derived = new Map<Symbol, ts.Expression>()
    function bind(pattern: ts.BindingName, input: Reference | undefined) {
      if (!input) return
      if (ts.isIdentifier(pattern)) {
        const symbol = resolved.get(pattern)
        if (symbol) refs.set(symbol, input)
      } else if (ts.isObjectBindingPattern(pattern)) {
        for (const field of pattern.elements) {
          const name = field.name && nameOf(field.propertyName ?? field.name)
          if (name && field.name) bind(field.name, member(input, name))
        }
      }
    }
    for (const [name, input] of params.inputs) bind(name, input)

    // An imported selector can return its argument or a path into it.
    // Resolve the parameter declaration so equal view types stay separate.
    function projection(call: ts.CallExpression) {
      const args = call.arguments.map(ref)
      if (!args.some(Boolean)) return
      const fn = implementation(call, checker)
      if (!fn?.body) return
      let value: ts.Node = fn.body
      if (ts.isBlock(value)) {
        const [result] = value.statements
        if (
          value.statements.length !== 1 ||
          !result ||
          !ts.isReturnStatement(result) ||
          !result.expression
        )
          return
        value = result.expression
      }
      const path: string[] = []
      value = unwrap(value)
      while (ts.isPropertyAccessExpression(value)) {
        path.push(value.name.text)
        value = unwrap(value.expression)
      }
      if (!ts.isIdentifier(value)) return
      const param = checker.getSymbolAtLocation(value)?.valueDeclaration?.resolve()
      if (!param || !ts.isParameterDeclaration(param)) return
      let input = args[fn.parameters.indexOf(param)]
      for (const key of path.reverse()) input = member(input, key)
      return input
    }

    function ref(node: ts.Node): Reference | undefined {
      node = unwrap(node)
      if (ts.isCallExpression(node)) return projection(node)
      if (ts.isIdentifier(node)) {
        const symbol = resolved.get(node)
        return symbol && refs.get(symbol)
      }
      if (ts.isObjectLiteralExpression(node)) {
        const props = new Map<string, Reference>()
        for (const field of node.properties) {
          if (ts.isSpreadAssignment(field)) {
            spread(props, ref(field.expression))
            continue
          }
          if (!field.name) continue
          const name = nameOf(field.name)
          if (!name) continue
          let value: Reference | undefined
          if (ts.isShorthandPropertyAssignment(field)) {
            const symbol = checker.getShorthandAssignmentValueSymbol(field)
            value = symbol && refs.get(symbol)
          } else if (ts.isPropertyAssignment(field)) value = ref(field.initializer)
          if (value) props.set(name, value)
          else props.delete(name)
        }
        return props.size ? props : undefined
      }
      if (ts.isPropertyAccessExpression(node)) return member(ref(node.expression), node.name.text)
      if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression))
        return member(ref(node.expression), node.argumentExpression.text)
      return undefined
    }

    function derivedValue(node: ts.Node) {
      const symbol = ts.isIdentifier(node) && resolved.get(node)
      return symbol ? derived.get(symbol) : undefined
    }

    function spread(props: Map<string, Reference>, input: Reference | undefined) {
      if (input instanceof Map) for (const [key, value] of input) props.set(key, value)
      else props.clear()
    }

    function follow(site: Site, active: string[]) {
      const args: (Reference | undefined)[] = []
      if (ts.isCallExpression(site)) {
        for (const arg of site.arguments) args.push(ref(arg))
      } else {
        if (ts.isIdentifier(site.tagName) && /^[a-z]/.test(site.tagName.text)) return
        const props = new Map<string, Reference>()
        for (const attr of site.attributes.properties) {
          if (ts.isJsxSpreadAttribute(attr)) {
            spread(props, ref(attr.expression))
            continue
          }
          const arg =
            attr.initializer && ts.isJsxExpression(attr.initializer) && attr.initializer.expression
          const value = arg && ref(arg)
          if (value) props.set(attr.name.getText(), value)
          else props.delete(attr.name.getText())
        }
        if (props.size) args.push(props)
      }
      if (!args.some(Boolean)) return
      const child = implementation(site, checker)
      if (!child?.body || visiting.has(child.body)) {
        opaque(ts.isCallExpression(site) ? site.expression : site.tagName, active)
        return
      }
      const inputs = new Map<ts.BindingName, Reference>()
      for (const [index, input] of args.entries()) {
        const param = child.parameters[index]
        if (input && param) inputs.set(param.name, input)
      }
      if (inputs.size) scope(child.body, { inputs, active })
    }

    function literal(node: ts.Node) {
      if (ts.isStringLiteralLikeNode(node)) return node.text
      const type = checker.getTypeAtLocation(node)
      return type.isStringLiteralType() ? type.value : undefined
    }

    function testStates(node: ts.Node, active: string[]) {
      const input = ref(node)
      if (typeof input === "object" && "action" in input)
        return active.filter((state) => actions.get(state)?.has(input.action))
      if (ts.isBinaryExpression(node)) {
        const { left, right, operatorToken } = node
        const state = ref(left) === "state" ? right : ref(right) === "state" ? left : undefined
        if (!state) return
        if (
          operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
        ) {
          const label = literal(state)
          if (label !== undefined) return active.filter((key) => key === label)
        }
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ref(node.expression.expression) === "view"
      ) {
        const method = node.expression.name.text
        if (method !== "is" && method !== "accepts") return
        const arg = node.arguments[0] && literal(node.arguments[0])
        if (arg === undefined) return
        return method === "is"
          ? active.filter((key) => key === arg || key.startsWith(arg + "."))
          : active.filter((key) => actions.get(key)?.has(arg))
      }
      return undefined
    }

    // Only the branch reachable by a state can contribute evidence for it.
    function branch(condition: ts.Node, active: string[]): { yes: string[]; no: string[] } {
      record(condition, active)
      let test = unwrap(condition)
      let inverse = false
      const seen = new Set<ts.Node>()
      while (!seen.has(test)) {
        seen.add(test)
        if (ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken) {
          inverse = !inverse
          test = unwrap(test.operand)
        } else {
          const alias = derivedValue(test)
          if (!alias) break
          test = unwrap(alias)
        }
      }
      if (ts.isBinaryExpression(test)) {
        const operator = test.operatorToken.kind
        const and = operator === ts.SyntaxKind.AmpersandAmpersandToken
        if (and || operator === ts.SyntaxKind.BarBarToken) {
          if (visiting.has(test)) return { yes: active, no: active }
          visiting.add(test)
          const left = branch(test.left, active)
          const right = branch(test.right, and ? left.yes : left.no)
          visiting.delete(test)
          const yes = and ? right.yes : [...new Set([...left.yes, ...right.yes])]
          const no = and ? [...new Set([...left.no, ...right.no])] : right.no
          return inverse ? { yes: no, no: yes } : { yes, no }
        }
      }
      const tested = testStates(test, active)
      if (!tested) {
        walk(test, active)
        return { yes: active, no: active }
      }
      if (
        ts.isBinaryExpression(test) &&
        test.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
      )
        inverse = !inverse
      cover(tested, condition.getText())
      const rest = active.filter((key) => !tested.includes(key))
      return inverse ? { yes: rest, no: tested } : { yes: tested, no: rest }
    }

    function cover(keys: string[], label: string) {
      for (const key of keys) if (!evidence.has(key)) evidence.set(key, label)
    }

    function flow(block: ts.Block, initial: string[]) {
      const { links, order } = routes<ts.Node>(block, (node) => {
        if (ts.isBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node))
          return { kind: "sequence", body: node.statements }
        if (ts.isIfStatement(node))
          return { kind: "if", yes: node.thenStatement, no: node.elseStatement }
        if (ts.isSwitchStatement(node)) {
          const clauses = node.caseBlock.clauses
          return { kind: "switch", clauses, hasDefault: clauses.some(ts.isDefaultClause) }
        }
        if (ts.isBreakStatement(node)) return { kind: "break" }
        if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return { kind: "stop" }
        return
      })
      const reached = new Map<ts.Node, string[]>()
      function enter(target: ts.Node | undefined, keys: string[]) {
        if (!target || !keys.length) return
        const seen = reached.get(target)
        reached.set(target, seen ? [...new Set([...seen, ...keys])] : keys)
      }
      enter(block, initial)
      for (const node of order) {
        const active = reached.get(node)
        if (!active) continue
        record(node, active)
        const { next } = links.get(node)!
        if (ts.isBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) {
          enter(node.statements[0] ?? next, active)
        } else if (ts.isIfStatement(node)) {
          const split = branch(node.expression, active)
          enter(node.thenStatement, split.yes)
          enter(node.elseStatement ?? next, split.no)
        } else if (ts.isSwitchStatement(node)) {
          const clauses = node.caseBlock.clauses
          const fallback = clauses.find(ts.isDefaultClause) ?? next
          if (ref(node.expression) !== "state") {
            walk(node.expression, active)
            for (const clause of clauses) enter(clause, active)
            if (fallback === next) enter(next, active)
            continue
          }
          record(node.expression, active)
          const remaining = new Set(active)
          for (const clause of clauses) {
            if (!ts.isCaseClause(clause)) continue
            const key = literal(clause.expression)
            if (key === undefined) {
              opaque(clause.expression, active)
              enter(clause, [...remaining])
            } else if (remaining.delete(key)) {
              cover([key], "Switch case")
              enter(clause, [key])
            }
          }
          enter(fallback, [...remaining])
        } else {
          if (ts.isReturnStatement(node) && active.length === 1 && renders(node))
            cover(active, "Fallback")
          walk(node, active)
          enter(next, active)
        }
      }
    }

    function walk(node: ts.Node, active: string[]) {
      if (!active.length || ts.isTypeNode(node)) return
      record(node, active)
      if (callable(node)) return
      if (ts.isBlock(node)) {
        flow(node, active)
        return
      }
      if (ts.isVariableDeclaration(node)) {
        if (node === binding || !node.initializer || !(node.parent.flags & ts.NodeFlags.Const))
          return
        const value = ref(node.initializer)
        if (value) bind(node.name, value)
        else if (ts.isIdentifier(node.name)) {
          const symbol = resolved.get(node.name)
          if (symbol) derived.set(symbol, node.initializer)
        }
        return
      }
      if (ts.isIdentifier(node)) {
        const init = derivedValue(node)
        if (init && !visiting.has(init)) {
          visiting.add(init)
          walk(init, active)
          visiting.delete(init)
        }
        return
      }
      if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) follow(node, active)
      if (
        ts.isJsxExpression(node) &&
        node.expression &&
        !ts.isJsxAttribute(node.parent) &&
        ref(node.expression) === "state"
      )
        cover(active, "State label")
      if (ts.isConditionalExpression(node)) {
        const { condition, whenTrue: yes, whenFalse: no } = node
        const split = branch(condition, active)
        if (split.yes.length === 1 && !split.no.includes(split.yes[0]!) && renders(yes))
          cover(split.yes, "Fallback")
        if (split.no.length === 1 && !split.yes.includes(split.no[0]!) && renders(no))
          cover(split.no, "Fallback")
        walk(yes, split.yes)
        walk(no, split.no)
        return
      }
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind
        if (
          operator === ts.SyntaxKind.AmpersandAmpersandToken ||
          operator === ts.SyntaxKind.BarBarToken
        ) {
          const split = branch(node.left, active)
          walk(node.right, operator === ts.SyntaxKind.BarBarToken ? split.no : split.yes)
          return
        }
      }
      if (ts.isBinaryExpression(node) || ts.isCallExpression(node)) {
        const matches = testStates(node, active)
        if (matches) cover(matches, node.getText())
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression
        if (
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "match" &&
          ref(callee.expression) === "view"
        ) {
          const arms = node.arguments[0]
          if (!arms || !ts.isObjectLiteralExpression(arms)) opaque(callee, active)
          else {
            const names = new Set(arms.properties.map((p) => "name" in p && nameOf(p.name)))
            cover(
              active.filter((key) => key !== "otherwise" && names.has(key)),
              "Match arm",
            )
            const rest = active.filter((key) => key === "otherwise" || !names.has(key))
            if (names.has("otherwise") && rest.length === 1) cover(rest, "Fallback")
          }
        } else follow(node, active)
      }
      if (ts.isElementAccessExpression(node) && ref(node.argumentExpression) === "state") {
        const table = checker.getTypeAtLocation(node.expression)
        cover(
          active.filter((key) => table.getProperty(key)),
          "Lookup",
        )
      }
      node.forEachChild((child) => walk(child, active))
    }
    visiting.add(root)
    walk(root, params.active)
    visiting.delete(root)
  }
  scope(body, { inputs: new Map([[binding.name, "view"]]), active: states })
  return { evidence, unknown }
}

export function checkBinding(
  call: ts.CallExpression,
  {
    checker,
    states,
    active,
  }: { checker: Checker; states: Map<number, States>; active: Map<number, Active> },
): Diagnostic[] {
  let binding = call.parent
  while (ts.isParenthesizedExpression(binding)) binding = binding.parent
  const screen = owner(call)
  if (!screen?.body || !ts.isVariableDeclaration(binding)) return []
  const actions = cases(call, checker)
  const pos = call.getStart()
  const name =
    ("name" in screen ? screen.name?.getText() : undefined) ??
    (ts.isVariableDeclaration(screen.parent)
      ? screen.parent.name.getText()
      : binding.name.getText())
  if (!actions?.size)
    return [
      {
        level: "warning",
        pos,
        message: name + " state coverage is unknown. The view has no finite set of states.",
      },
    ]
  states.set(pos, actions)
  const locations: Active = new Map()
  active.set(pos, locations)
  const { evidence, unknown } = trace({ binding, body: screen.body, checker, actions, locations })
  const statement = binding.parent.parent
  const comment = statement
    .getFullText()
    .slice(0, statement.getLeadingTriviaWidth())
    .match(/(?:^|\n)[ \t]*\/\/\s*fsm-ignore[ \t]+([^\n]+)\r?\n[ \t]*$/)
  const issues: Diagnostic[] = []
  if (comment) {
    for (const key of comment[1]!.trim().split(/[\s,]+/)) {
      if (!actions.has(key) || evidence.has(key)) {
        issues.push({
          level: "error",
          pos,
          message: `${actions.has(key) ? "Redundant" : "Unknown"} fsm-ignore state "${key}" in ${name}.`,
        })
      } else {
        evidence.set(key, "Ignored")
        issues.push({ level: "warning", pos, message: `${name} intentionally ignores "${key}".` })
      }
    }
  }
  const missing = [...actions.keys()].filter((key) => !evidence.has(key) && !unknown.has(key))
  const opaque = [...unknown].find(([key]) => !evidence.has(key))?.[1]
  if ((missing.length || opaque) && actions.size > 1) {
    const rows = [...actions.keys()].map(
      (key) =>
        "  " + key + "  " + (evidence.get(key) ?? (unknown.has(key) ? "Unknown" : "Missing")),
    )
    const message = missing.length
      ? `${name} does not handle ${missing.map((key) => JSON.stringify(key)).join(", ")}.`
      : `${name} state coverage is incomplete at ${opaque!.getText()}.`
    issues.push({
      level: missing.length ? "error" : "warning",
      pos,
      message: [message, ...rows].join("\n"),
    })
  }
  return issues
}
