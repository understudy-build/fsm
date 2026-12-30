import * as ts from "tsrs/ast"
import type { Checker } from "tsrs/sync"

import { callable, definition, implementation, owner, unwrap } from "./calls.js"

// Only follow a function's own return expressions. JSX inside a nested
// function belongs to that component, not to the factory creating it.
function returns(body: ts.Node) {
  if (!ts.isBlock(body)) return [body]
  const expressions: ts.Node[] = []
  function collect(node: ts.Node) {
    if (ts.isReturnStatement(node)) {
      if (node.expression) expressions.push(node.expression)
    } else if (!callable(node)) node.forEachChild(collect)
  }
  collect(body)
  return expressions
}

function markup(node: ts.Node): boolean {
  if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node) || ts.isJsxFragment(node))
    return true
  return !callable(node) && !!node.forEachChild((child) => markup(child) || undefined)
}

export function factories(source: ts.SourceFile, checker: Checker) {
  const calls = new Set<ts.CallExpression>()
  const forwarded = new Set<ts.CallExpression>()
  const known = new Map<ts.Node, boolean>()

  function factory(body: ts.Node) {
    const previous = known.get(body)
    if (previous !== undefined) return previous
    known.set(body, false)
    const seen = new Set<ts.Node>()
    function supplies(node: ts.Node): boolean {
      const value = definition(node, checker)
      if (!value || seen.has(value)) return false
      seen.add(value)
      if (callable(value)) return !!value.body && returns(value.body).some(markup)
      if (ts.isCallExpression(value)) {
        const fn = implementation(value, checker)
        if (!fn?.body || !factory(fn.body)) return false
        // Instrument the outer call once. Recording an intermediate result
        // as a second supplier would make that component look shared.
        if (owner(value)?.body === body) forwarded.add(value)
        return true
      }
      if (ts.isObjectLiteralExpression(value)) {
        let found = false
        for (const prop of value.properties) {
          if (!("name" in prop) || !prop.name || !/^[A-Z]/.test(prop.name.getText())) continue
          const member = ts.isPropertyAssignment(prop) ? prop.initializer : prop
          if (supplies(member)) found = true
        }
        return found
      }
      if (ts.isConditionalExpression(value)) {
        const yes = supplies(value.whenTrue)
        const no = supplies(value.whenFalse)
        return yes || no
      }
      return false
    }
    const result = returns(body).map(supplies).some(Boolean)
    known.set(body, result)
    return result
  }

  function candidate(node: ts.Node) {
    const value = unwrap(node)
    if (ts.isConditionalExpression(value)) {
      candidate(value.whenTrue)
      candidate(value.whenFalse)
    } else if (ts.isPropertyAccessExpression(value)) candidate(value.expression)
    else if (ts.isCallExpression(value)) {
      const fn = implementation(value, checker)
      if (!fn?.body || !factory(fn.body)) return
      calls.add(value)
      const enclosing = owner(value)
      if (enclosing?.body) factory(enclosing.body)
    }
  }
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.initializer) candidate(node.initializer)
    node.forEachChild(visit)
  }
  visit(source)
  return new Set([...calls].filter((call) => !forwarded.has(call)).map((call) => call.getStart()))
}
