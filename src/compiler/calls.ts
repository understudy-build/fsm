import * as ts from "tsrs/ast"
import { SymbolFlags, type Checker, type Symbol } from "tsrs/sync"

export function callable(node: ts.Node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isArrowFunction(node)
  )
}

export function owner(node: ts.Node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (callable(parent)) return parent
  }
  return undefined
}

export function unwrap(node: ts.Node): ts.Node {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    node = node.expression
  return node
}

export function original(symbol: Symbol, checker: Checker) {
  return symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
}

// An explicit function type can hide the body from getResolvedSignature.
// Follow immutable aliases to the implementation, never a lookalike type.
export function definition(expression: ts.Node, checker: Checker) {
  const seen = new Set<Symbol>()
  let value = unwrap(expression)
  while (
    ts.isIdentifier(value) ||
    ts.isPropertyAccessExpression(value) ||
    ts.isShorthandPropertyAssignment(value)
  ) {
    const symbol: Symbol | undefined = ts.isShorthandPropertyAssignment(value)
      ? checker.getShorthandAssignmentValueSymbol(value)
      : checker.getSymbolAtLocation(value)
    if (!symbol || seen.has(symbol)) return
    seen.add(symbol)
    const decl: ts.Node | undefined = original(symbol, checker).valueDeclaration?.resolve()
    if (!decl) return
    if (
      ts.isVariableDeclaration(decl) &&
      decl.parent.flags & ts.NodeFlags.Const &&
      decl.initializer
    )
      value = unwrap(decl.initializer)
    else if (ts.isPropertyAssignment(decl)) value = unwrap(decl.initializer)
    else if (ts.isShorthandPropertyAssignment(decl)) value = decl
    else return decl
  }
  return value
}

export type Site = ts.CallExpression | ts.JsxSelfClosingElement | ts.JsxOpeningElement

export function implementation(site: Site, checker: Checker) {
  const callee = ts.isCallExpression(site) ? site.expression : site.tagName
  const decl = definition(callee, checker)
  if (!decl) return
  if (callable(decl)) return decl.body ? decl : undefined
  // Curried factories and destructured members can resolve to a concrete
  // signature. A parameter or ambient variable can merely share its type.
  if (!ts.isCallExpression(decl) && !ts.isBindingElement(decl)) return
  const signature = checker.getResolvedSignature(site).declaration?.resolve()
  return signature && callable(signature) && signature.body ? signature : undefined
}
