import { dirname } from "node:path"

import * as ts from "tsrs/ast"
import {
  API,
  ModuleKind,
  SymbolFlags,
  type Checker,
  type ModuleResolver,
  type Project,
  type Snapshot,
  type Symbol,
} from "tsrs/sync"

import { callable, implementation, original, owner, unwrap } from "./calls.js"
import { factories } from "./factories.js"
import { checkBinding, type Active, type Diagnostic, type States } from "./states.js"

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
      if (wanted.includes(entry.name)) {
        const name = module === "@understudy-build/fsm" ? "f." + entry.name : entry.name
        names.set(original(entry, checker), name)
      }
    }
  }
  collect("@understudy-build/fsm/dom", ["machine", "actor", "source", "deferred", "onDispose"])
  collect("@understudy-build/fsm", ["actor", "machine", "on", "after", "run", "task", "to", "stay"])
  collect("@understudy-build/fsm/query", ["query"])
  collect("@tanstack/query-core", ["QueryClient"])
  return names
}

function inspect(source: ts.SourceFile, context: { checker: Checker; names: Map<Symbol, string> }) {
  const { checker, names } = context
  const resources = new Map<number, string>()
  const models = new Map<number, string>()
  const states = new Map<number, States>()
  const active = new Map<number, Active>()
  const issues: Diagnostic[] = []
  const components = new Set<ts.Node>()
  const calls = new Map<ts.CallExpression, Symbol | undefined>()
  // A local const does not have TypeScript's Alias flag. Follow only
  // immutable, direct assignments. Never infer identity from a call signature.
  function targetOf(expression: ts.Expression) {
    const seen = new Set<Symbol>()
    let symbol = checker.getSymbolAtLocation(unwrap(expression))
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
      const value = unwrap(decl.initializer)
      if (!ts.isIdentifier(value) && !ts.isPropertyAccessExpression(value)) return symbol
      symbol = checker.getSymbolAtLocation(value)
    }
    return undefined
  }

  function visit(node: ts.Node) {
    if (
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxOpeningElement(node) ||
      ts.isJsxFragment(node)
    ) {
      const component = owner(node)
      if (component) components.add(component)
    }
    if (ts.isCallExpression(node)) {
      const target = targetOf(node.expression)
      calls.set(node, target)
      const name = target && names.get(target)
      if (name?.startsWith("f.")) models.set(node.getStart(), name.slice(2))
      else if (name && name !== "QueryClient") {
        resources.set(node.getStart(), name)
        if (name === "machine" || name === "actor")
          issues.push(...checkBinding(node, { checker, states, active }))
      }
    }
    node.forEachChild(visit)
  }
  visit(source)
  // Follow calls that run now. A function passed to an event, disposal
  // hook or opaque library isn't known to run during preparation.
  const visited = new Set<ts.Node>()
  function prepare(call: ts.CallExpression, entry: ts.CallExpression) {
    const target = calls.has(call) ? calls.get(call) : targetOf(call.expression)
    if (target && names.has(target)) return
    const parent = target?.name === "mount" && target.getParent()
    if (parent && names.get(parent) === "QueryClient") {
      const file = call.getSourceFile()
      const pos = call.getStart()
      const { line, character } = file.getLineAndCharacterOfPosition(pos)
      const location = file === source ? "" : ` at ${file.fileName}:${line + 1}:${character + 1}`
      issues.push({
        level: "error",
        pos: file === source ? pos : entry.getStart(),
        message: `Move QueryClient.mount()${location} out of render preparation. Mount the client at application startup.`,
      })
      return
    }
    const fn = implementation(call, checker)
    if (!fn?.body || visited.has(fn.body) || components.has(fn)) return
    visited.add(fn.body)
    function run(node: ts.Node) {
      if (callable(node) || ts.isTypeNode(node)) return
      if (ts.isCallExpression(node)) prepare(node, entry)
      node.forEachChild(run)
    }
    run(fn.body)
  }
  for (const call of calls.keys()) {
    const scope = owner(call)
    if (scope && components.has(scope)) prepare(call, call)
  }
  return { resources, states, active, models, issues }
}

/** A build owns the snapshots. A watch edit can reuse their TypeScript programs,
 * but symbols, resolvers and checkers always belong to one snapshot. */
export function coverage(root: string) {
  const api = new API({ cwd: root })
  const snapshots: Snapshot[] = []
  const resolvers = new Set<ModuleResolver>()
  const projects = new Map<Project, (file: string) => Map<Symbol, string>>()
  const analyses = new Map<string, ReturnType<typeof inspect>>()
  function register(snapshot: Snapshot) {
    snapshots.push(snapshot)
    for (const project of snapshot.getProjects()) {
      const resolver = api.createModuleResolver(project.program.getCompilerOptions())
      resolvers.add(resolver)
      const modules = new Map<string, Map<Symbol, string>>()
      projects.set(project, (directory) => {
        let names = modules.get(directory)
        if (!names) {
          names = exportsFor(directory, { resolver, project })
          modules.set(directory, names)
        }
        return names
      })
    }
  }
  function update(file: string) {
    analyses.clear()
    projects.clear()
    for (const resolver of resolvers) resolver.dispose()
    resolvers.clear()
    for (const previous of snapshots.splice(0)) {
      register(previous.update({ fileNotifications: { changed: [file] }, ensurePrograms: true }))
      previous.dispose()
    }
  }
  function projectFor(file: string) {
    for (const project of projects.keys()) {
      if (project.program.getSourceFile(file)) return project
    }
    const snapshot = api.createSnapshot({ openFiles: [file] })
    register(snapshot)
    return snapshot.getProjects().find((project) => project.program.getSourceFile(file))
  }
  function context(file: string) {
    const project = projectFor(file)
    const source = project?.program.getSourceFile(file)
    if (!project || !source) throw new Error("Cannot open TypeScript project for " + file)
    return { project, source }
  }
  function analyze(file: string) {
    const known = analyses.get(file)
    if (known) return known
    const { project, source } = context(file)
    const result = inspect(source, {
      checker: project.checker,
      names: projects.get(project)!(dirname(file)),
    })
    analyses.set(file, result)
    return result
  }
  return {
    analyze,
    projectFor,
    source: (file: string) => context(file).source,
    update,
    jsxImportSource: (file: string) =>
      projectFor(file)?.program.getCompilerOptions().jsxImportSource,
    resources: (file: string): ReadonlyMap<number, string> => analyze(file).resources,
    states: (file: string) => analyze(file).states,
    factories(file: string) {
      const { project, source } = context(file)
      return factories(source, project.checker)
    },
    check: (file: string) => analyze(file).issues,
    close: () => api.close(),
  }
}
