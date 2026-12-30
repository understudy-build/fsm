import { dirname } from "node:path"

import * as ts from "tsrs/ast"
import {
  API,
  ModuleKind,
  SymbolFlags,
  type Checker,
  type ModuleResolver,
  type Project,
  type Symbol,
} from "tsrs/sync"

import { checkBinding, owner, type Diagnostic, type States } from "./states.js"

function original(symbol: Symbol, checker: Checker) {
  return symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
}

// Compare canonical symbols, so namespace imports, renames and re-exports
// behave alike. A different library can export its own `machine`.
function exportsFor(directory: string, context: { project: Project; resolver: ModuleResolver }) {
  const {
    project: { checker, program },
    resolver,
  } = context
  const names = new Map<Symbol, string>()
  function collect(module: string, wanted: string[]) {
    const path = resolver.resolveModuleName(module, directory, ModuleKind.ESNext).resolvedModule
    const source = path && program.getSourceFile(path.resolvedFileName)
    const symbol = source && checker.getSymbolAtLocation(source)
    if (!symbol) return
    for (const entry of checker.getExportsOfModule(symbol)) {
      if (wanted.includes(entry.name)) names.set(original(entry, checker), entry.name)
    }
  }
  collect("@understudy-build/fsm/dom", ["machine", "actor", "source", "deferred", "onDispose"])
  collect("@understudy-build/fsm/query", ["query"])
  collect("@tanstack/query-core", ["QueryClient"])
  return names
}

// A plain factory returns a component or a record of components. Follow
// imported implementations, but leave arbitrary objects and opaque calls alone.
function factories(source: ts.SourceFile, checker: Checker) {
  const calls = new Set<number>()
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isVariableDeclaration(node.parent)) {
      const fn = checker.getResolvedSignature(node).declaration?.resolve()
      if (
        fn &&
        (ts.isFunctionDeclaration(fn) ||
          ts.isFunctionExpression(fn) ||
          ts.isMethodDeclaration(fn) ||
          ts.isArrowFunction(fn)) &&
        fn.body
      ) {
        const last = ts.isBlock(fn.body) ? fn.body.statements.at(-1) : fn.body
        const returned = last && (ts.isReturnStatement(last) ? last.expression : last)
        if (
          returned &&
          (ts.isFunctionExpression(returned) ||
            ts.isArrowFunction(returned) ||
            (ts.isObjectLiteralExpression(returned) &&
              returned.properties.some(
                (prop) => "name" in prop && prop.name && /^[A-Z]/.test(prop.name.getText()),
              )))
        ) {
          calls.add(node.getStart())
        }
      }
    }
    node.forEachChild(visit)
  }
  visit(source)
  return calls
}

function inspect(source: ts.SourceFile, context: { checker: Checker; names: Map<Symbol, string> }) {
  const { checker, names } = context
  const resources = new Map<number, string>()
  const states = new Map<number, States>()
  const issues: Diagnostic[] = []
  const components = new Set<ts.Node>()
  const starts: ts.CallExpression[] = []
  // A local const does not have TypeScript's Alias flag. Follow only
  // immutable, direct assignments. Never infer identity from a call signature.
  function targetOf(expression: ts.Expression) {
    const seen = new Set<Symbol>()
    let symbol = checker.getSymbolAtLocation(expression)
    while (symbol) {
      symbol = original(symbol, checker)
      if (
        names.has(symbol) ||
        !(symbol.flags & SymbolFlags.BlockScopedVariable) ||
        seen.has(symbol)
      )
        return symbol
      seen.add(symbol)
      const decl = symbol.valueDeclaration?.resolve()
      if (
        !decl ||
        !ts.isVariableDeclaration(decl) ||
        !(decl.parent.flags & ts.NodeFlags.Const) ||
        !decl.initializer
      )
        return symbol
      const value = decl.initializer
      if (!ts.isIdentifier(value) && !ts.isPropertyAccessExpression(value)) return symbol
      symbol = checker.getSymbolAtLocation(value)
    }
    return undefined
  }

  function visit(node: ts.Node) {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const component = owner(node)
      if (component) components.add(component)
    }
    if (ts.isCallExpression(node)) {
      const target = targetOf(node.expression)
      const name = target && names.get(target)
      if (name && name !== "QueryClient") {
        resources.set(node.getStart(), name)
        if (name === "machine" || name === "actor")
          issues.push(...checkBinding(node, { checker, states }))
      } else if (target?.name === "mount") {
        const parent = target.getParent()
        if (parent && names.get(parent) === "QueryClient") starts.push(node)
      }
    }
    node.forEachChild(visit)
  }
  visit(source)
  for (const start of starts) {
    const enclosing = owner(start)
    if (enclosing && components.has(enclosing)) {
      issues.push({
        level: "error",
        pos: start.getStart(),
        message:
          "Move QueryClient.mount() out of render preparation. Mount the client at application startup.",
      })
    }
  }
  return { resources, states, issues, factories: () => factories(source, checker) }
}

/** A snapshot belongs to a build. Release it before reading a changed module in watch mode. */
export function coverage(root: string) {
  const api = new API({ cwd: root })
  const projects = new Map<Project, (file: string) => Map<Symbol, string>>()
  const analyses = new Map<string, ReturnType<typeof inspect>>()
  function projectFor(file: string) {
    for (const project of projects.keys()) {
      if (project.program.getSourceFile(file)) return project
    }
    const snapshot = api.createSnapshot({ openFiles: [file] })
    for (const project of snapshot.getProjects()) {
      const resolver = api.createModuleResolver(project.program.getCompilerOptions())
      const modules = new Map<string, Map<Symbol, string>>()
      projects.set(project, (directory) => {
        let names = modules.get(directory)
        if (!names) {
          names = exportsFor(directory, { resolver, project })
          modules.set(directory, names)
        }
        return names
      })
      if (project.program.getSourceFile(file)) return project
    }
    return undefined
  }
  function analyze(file: string) {
    const known = analyses.get(file)
    if (known) return known
    const project = projectFor(file)
    const source = project?.program.getSourceFile(file)
    if (!project || !source) throw new Error("Cannot open TypeScript project for " + file)
    const result = inspect(source, {
      checker: project.checker,
      names: projects.get(project)!(dirname(file)),
    })
    analyses.set(file, result)
    return result
  }
  return {
    jsxImportSource: (file: string) =>
      projectFor(file)?.program.getCompilerOptions().jsxImportSource,
    resources: (file: string): ReadonlyMap<number, string> => analyze(file).resources,
    states: (file: string) => analyze(file).states,
    factories: (file: string) => analyze(file).factories(),
    check: (file: string) => analyze(file).issues,
    close: () => api.close(),
  }
}
