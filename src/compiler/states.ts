import * as ts from "tsrs/ast"
import { TypeFlags, type Checker, type Symbol } from "tsrs/sync"

export type Diagnostic = { level: "warning" | "error"; message: string; pos: number }

function component(node: ts.Node) {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
}

export function owner(node: ts.Node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (component(parent)) return parent
  }
  return undefined
}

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

function unwrap(node: ts.Node): ts.Node {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    node = node.expression
  return node
}

function nameOf(node: ts.Node) {
  return ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : undefined
}

function returns(node: ts.Statement): boolean {
  if (ts.isReturnStatement(node)) return true
  if (!ts.isBlock(node)) return false
  const last = node.statements.at(-1)
  return !!last && returns(last)
}

function renders(node: ts.Node): boolean {
  node = unwrap(node)
  if (ts.isReturnStatement(node)) return !!node.expression && renders(node.expression)
  if (ts.isBlock(node)) {
    const last = node.statements.at(-1)
    return !!last && renders(last)
  }
  return (
    node.kind !== ts.SyntaxKind.NullKeyword &&
    node.kind !== ts.SyntaxKind.FalseKeyword &&
    !(ts.isStringLiteral(node) && node.text === "") &&
    !(ts.isIdentifier(node) && node.text === "undefined")
  )
}

export type States = Map<string, Set<string>>

type Origin = {
  binding: ts.VariableDeclaration
  body: ts.Node
  actions: States
  checker: Checker
}

// Start a fresh trace for each binding and each invocation of a child.
// The same child may receive views of the same type from different actors.
function trace({ binding, body, actions, checker }: Origin) {
  const evidence = new Map<string, string>()
  const states = [...actions.keys()]
  const visiting = new Set<ts.Node>()
  let opaque: ts.Node | undefined

  function scope(
    root: ts.Node,
    params: { name: ts.BindingName; input: Reference; active: string[] },
  ) {
    // Resolve every use in one request. A separate tsrs round trip for
    // each identifier makes even small templates expensive across many routes.
    const uses: ts.Identifier[] = []
    function collect(node: ts.Node) {
      if (ts.isIdentifier(node)) uses.push(node)
      else if (!component(node) && !ts.isTypeNode(node)) node.forEachChild(collect)
    }
    collect(params.name)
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
    bind(params.name, params.input)

    function ref(node: ts.Node): Reference | undefined {
      node = unwrap(node)
      if (ts.isIdentifier(node)) {
        const symbol = resolved.get(node)
        return symbol && refs.get(symbol)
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

    function follow(site: ts.JsxSelfClosingElement | ts.JsxOpeningElement, active: string[]) {
      const props = new Map<string, Reference>()
      for (const attr of site.attributes.properties) {
        if (!ts.isJsxAttribute(attr) || !attr.initializer || !ts.isJsxExpression(attr.initializer))
          continue
        const arg = attr.initializer.expression
        const value = arg && ref(arg)
        if (value) props.set(attr.name.getText(), value)
      }
      if (!props.size || (ts.isIdentifier(site.tagName) && /^[a-z]/.test(site.tagName.text))) return
      const child = checker.getResolvedSignature(site).declaration?.resolve()
      if (
        !child ||
        !component(child) ||
        !child.body ||
        !child.parameters[0] ||
        visiting.has(child.body)
      ) {
        opaque ??= site.tagName
        return
      }
      scope(child.body, { name: child.parameters[0].name, input: props, active })
    }

    function testStates(node: ts.Node, active: string[]) {
      const input = ref(node)
      if (typeof input === "object" && "action" in input)
        return active.filter((state) => actions.get(state)?.has(input.action))
      if (ts.isBinaryExpression(node)) {
        const { left, right, operatorToken } = node
        const state = ref(left) === "state" ? right : ref(right) === "state" ? left : undefined
        if (!state || !ts.isStringLiteral(state)) return
        if (
          operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
        )
          return active.filter((key) => key === state.text)
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ref(node.expression.expression) === "view"
      ) {
        const arg = node.arguments[0]
        if (!arg || !ts.isStringLiteral(arg)) return
        if (node.expression.name.text === "is")
          return active.filter((key) => key === arg.text || key.startsWith(arg.text + "."))
        if (node.expression.name.text === "accepts")
          return active.filter((key) => actions.get(key)?.has(arg.text))
      }
      return undefined
    }

    // Only the branch reachable by a state can contribute evidence for it.
    function branch(condition: ts.Node, active: string[]) {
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
      const tested = testStates(test, active)
      if (!tested) return
      if (
        ts.isBinaryExpression(test) &&
        test.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
      )
        inverse = !inverse
      cover(tested, condition.getText())
      const rest = active.filter((key) => !tested.includes(key))
      return { yes: inverse ? rest : tested, no: inverse ? tested : rest, rest, inverse }
    }

    function cover(keys: string[], label: string) {
      for (const key of keys) if (!evidence.has(key)) evidence.set(key, label)
    }

    function walk(node: ts.Node, active: string[]) {
      if (!active.length || component(node) || ts.isTypeNode(node)) return
      if (ts.isBlock(node)) {
        for (const statement of node.statements) {
          if (
            ts.isIfStatement(statement) &&
            !statement.elseStatement &&
            returns(statement.thenStatement)
          ) {
            const split = branch(statement.expression, active)
            if (split) {
              walk(statement.thenStatement, split.yes)
              active = split.no
              continue
            }
          }
          if (ts.isReturnStatement(statement) && active.length === 1 && renders(statement))
            cover(active, "Fallback")
          walk(statement, active)
          if (returns(statement)) break
        }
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
      if (ts.isConditionalExpression(node) || ts.isIfStatement(node)) {
        const test = ts.isConditionalExpression(node) ? node.condition : node.expression
        const yes = ts.isConditionalExpression(node) ? node.whenTrue : node.thenStatement
        const no = ts.isConditionalExpression(node) ? node.whenFalse : node.elseStatement
        const split = branch(test, active)
        if (split) {
          const fallback = split.inverse ? yes : no
          if (split.rest.length === 1 && fallback && renders(fallback))
            cover(split.rest, "Fallback")
          walk(yes, split.yes)
          if (no) walk(no, split.no)
          return
        }
      }
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind
        if (
          operator === ts.SyntaxKind.AmpersandAmpersandToken ||
          operator === ts.SyntaxKind.BarBarToken
        ) {
          const split = branch(node.left, active)
          if (split) {
            walk(node.right, operator === ts.SyntaxKind.BarBarToken ? split.no : split.yes)
            return
          }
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
          if (!arms || !ts.isObjectLiteralExpression(arms)) opaque ??= callee
          else {
            const names = new Set(arms.properties.map((p) => "name" in p && nameOf(p.name)))
            cover(
              active.filter((key) => key !== "otherwise" && names.has(key)),
              "Match arm",
            )
            const rest = active.filter((key) => key === "otherwise" || !names.has(key))
            if (names.has("otherwise") && rest.length === 1) cover(rest, "Fallback")
          }
        } else if (node.arguments.some((arg) => ref(arg) === "view")) opaque ??= callee
      }
      if (ts.isSwitchStatement(node) && ref(node.expression) === "state") {
        const labels = new Set(
          node.caseBlock.clauses.filter(ts.isCaseClause).map((c) => nameOf(c.expression)),
        )
        cover(
          active.filter((key) => labels.has(key)),
          "Switch case",
        )
        const rest = active.filter((key) => !labels.has(key))
        if (rest.length === 1 && node.caseBlock.clauses.some(ts.isDefaultClause))
          cover(rest, "Default")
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
  scope(body, { name: binding.name, input: "view", active: states })
  return { evidence, opaque }
}

export function checkBinding(
  call: ts.CallExpression,
  { checker, states }: { checker: Checker; states: Map<number, States> },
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
  const { evidence, opaque } = trace({ binding, body: screen.body, checker, actions })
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
  const missing = [...actions.keys()].filter((key) => !evidence.has(key))
  if (missing.length && actions.size > 1) {
    const rows = [...actions.keys()].map(
      (key) => "  " + key + "  " + (evidence.get(key) ?? (opaque ? "Unknown" : "Missing")),
    )
    const message = opaque
      ? `${name} state coverage is incomplete at ${opaque.getText()}.`
      : `${name} does not handle ${missing.map((key) => JSON.stringify(key)).join(", ")}.`
    issues.push({
      level: opaque ? "warning" : "error",
      pos,
      message: [message, ...rows].join("\n"),
    })
  }
  return issues
}
