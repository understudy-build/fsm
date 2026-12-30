import * as ts from "tsrs/ast"

import { bindings, type Origin, type Transition } from "./bindings.js"
import { callable, definition } from "./calls.js"
import { coverage } from "./coverage.js"
import { write, type Write } from "./edit.js"
import { callable as fn, children, syntax } from "./syntax.js"

const runtime = "@understudy-build/fsm/dom"

// Only leading comments are JSX directives. A string of sample TSX in a React
// file must never switch that file to the native runtime.
function pragma(code: string) {
  const comment = /\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)/y
  let match
  while ((match = comment.exec(code))) {
    const source = /@jsxImportSource\s+([^\s*]+)/.exec(match[0])
    if (source) return source[1]
  }
  return undefined
}

// Cached records can outlive a TypeScript snapshot. Store positions and
// paths here, and always read nodes from the live project.
type Module = {
  imports: Map<string, "static" | "lazy" | "type">
  native: boolean
  mappers: Set<number>
}

// Resolve the source graph without invoking Vite's loader. Dynamic imports
// stay in the application and never become eager runtime dependencies.
export function application(root: string) {
  const project = coverage(root)
  const modules = new Map<string, Module>()
  const appFiles = new Set<string>()
  const effects = new Map<string, Map<number, Write>>()
  const screens = new Map<string, ReturnType<typeof screen>>()
  function discover(file: string) {
    if (modules.has(file)) return
    const program = project.projectFor(file)?.program
    const source = program?.getSourceFile(file)
    if (!program || !source || source.isDeclarationFile) return
    const imports: Module["imports"] = new Map()
    const native =
      file.endsWith(".tsx") &&
      (pragma(source.text) ?? program.getCompilerOptions().jsxImportSource) === runtime
    modules.set(file, { imports, native, mappers: new Set() })
    for (const spec of source.imports) {
      if (!ts.isStringLiteralLikeNode(spec) || spec.text.startsWith("@understudy-build/fsm"))
        continue
      const node = spec.parent
      const lazy = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
      const value =
        lazy ||
        (ts.isImportDeclaration(node) &&
          node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) ||
        (ts.isExportDeclaration(node) && !node.isTypeOnly)
      const path = program.getResolvedModuleFromModuleSpecifier(
        spec,
        source.fileName,
      )?.resolvedFileName
      if (
        !path ||
        path.includes("/node_modules/") ||
        !/\.tsx?$/.test(path) ||
        path.endsWith(".d.ts")
      )
        continue
      // Type declarations can change a screen's state union, but never
      // contribute a screen or a mapper to the executable graph.
      if (!value || (file.endsWith(".tsx") && !native)) {
        if (!imports.has(path)) imports.set(path, "type")
      } else if (imports.get(path) !== "static") imports.set(path, lazy ? "lazy" : "static")
      discover(path)
    }
  }

  function transition(mapper: ts.Node): Transition | undefined {
    const file = mapper.getSourceFile().fileName
    const pos =
      ts.isFunctionDeclaration(mapper) && mapper.name ? mapper.name.getStart() : mapper.getStart()
    const target = modules.get(file)
    if (!target || (!target.native && file.endsWith(".tsx"))) return
    let writes = effects.get(file)
    if (!writes) {
      const tree = syntax(mapper.getSourceFile().text, file)
      const found = new Map<number, Write>()
      function visit(node: Parameters<typeof children>[0]) {
        if (fn(node)) {
          const change = write(node, tree.binding)
          if (change)
            found.set(
              node.type === "FunctionDeclaration" && node.id ? node.id.start : node.start,
              change,
            )
        }
        for (const child of children(node)) visit(child)
      }
      visit(tree.program)
      effects.set(file, (writes = found))
    }
    const change = writes.get(pos)
    if (!change) return
    return { file, pos, write: change }
  }

  // Follow the model passed to this particular mount through consts,
  // re-exports and borrowed actor construction. Unknown functions stay opaque.
  function transitions(model: ts.Node) {
    const found: Transition[] = []
    const seen = new Set<ts.Node>()
    function follow(node: ts.Node) {
      if (seen.has(node) || callable(node) || ts.isTypeNode(node)) return
      seen.add(node)
      const file = node.getSourceFile().fileName
      if (!modules.has(file)) return
      const checker = project.projectFor(file)!.checker
      if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
        const value = definition(node, checker)
        if (value && ts.isExpression(value)) follow(value)
        return
      }
      if (ts.isCallExpression(node)) {
        const kind = project.analyze(file).models.get(node.getStart())
        if (!kind) return
        if (kind === "to" || kind === "stay") {
          const arg = node.arguments[kind === "stay" ? 0 : 1]
          const fn = arg && definition(arg, checker)
          const edit = fn && callable(fn) && transition(fn)
          if (edit) found.push(edit)
        } else if (kind === "machine" || kind === "actor") {
          const model = node.arguments[kind === "machine" ? 1 : 0]
          if (model) follow(model)
        } else for (const arg of node.arguments) follow(arg)
        return
      }
      if (ts.isPropertyAssignment(node)) follow(node.initializer)
      else node.forEachChild(follow)
    }
    follow(model)
    return found
  }

  function screen(file: string) {
    const source = project.source(file)
    const analysis = project.analyze(file)
    const actors = new Map<number, Origin>()
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        const pos = node.getStart()
        const states = analysis.states.get(pos)
        const model = node.arguments[0]
        if (states && model)
          actors.set(pos, {
            states,
            active: analysis.active.get(pos)!,
            transitions: transitions(model),
          })
      }
      node.forEachChild(visit)
    }
    if (analysis.states.size) visit(source)
    const tree = syntax(source.text, file)
    const graph = bindings(tree, { actors, resources: analysis.resources })
    return { ...analysis, ...graph, actors }
  }

  function entry(file: string) {
    discover(file)
    const reachable = new Set([file])
    for (const path of reachable) {
      const mod = modules.get(path)
      if (!mod) continue
      for (const [child, kind] of mod.imports) if (kind !== "type") reachable.add(child)
      if (!mod.native) continue
      const result = screens.get(path) ?? screen(path)
      screens.set(path, result)
      for (const [id, actor] of result.actors)
        for (const edit of actor.transitions)
          if (edit.write.kind === "key" || result.reads.has(id))
            modules.get(edit.file)!.mappers.add(edit.pos)
    }
    if ([...reachable].some((path) => screens.has(path)))
      for (const path of reachable) appFiles.add(path)
    return reachable
  }

  function update(file: string, entries: Map<string, Set<string>>) {
    // Global scripts and module augmentations can change unrelated types.
    if (!modules.has(file)) return
    const before = project.source(file)
    if (!before.externalModuleIndicator || before.moduleAugmentations.length) return
    project.update(file)
    const after = project.source(file)
    if (!after.externalModuleIndicator || after.moduleAugmentations.length) return

    // A lazy route may have no Vite node. Follow the source imports all the
    // way to the entries responsible for checking its diagnostics.
    const parents = new Map<string, Set<string>>()
    const previous = new Map<string, Set<number>>()
    for (const [path, mod] of modules) {
      for (const child of mod.imports.keys()) {
        let paths = parents.get(child)
        if (!paths) parents.set(child, (paths = new Set()))
        paths.add(path)
      }
      if (mod.mappers.size) {
        previous.set(path, mod.mappers)
        mod.mappers = new Set()
      }
    }
    const changed = new Set([file])
    for (const path of changed) {
      for (const parent of parents.get(path) ?? []) changed.add(parent)
      modules.delete(path)
      screens.delete(path)
      effects.delete(path)
    }
    appFiles.clear()
    for (const name of entries.keys()) entries.set(name, entry(name))
    for (const path of screens.keys()) if (!appFiles.has(path)) screens.delete(path)

    const retained = new Set(entries.keys())
    for (const path of retained) {
      for (const child of modules.get(path)?.imports.keys() ?? []) retained.add(child)
    }

    // A screen can start or stop using a narrow edit without changing its
    // imported mapper. Refresh that module even though it imports no screen.
    for (const [path, mod] of modules) {
      if (!retained.has(path)) {
        modules.delete(path)
        effects.delete(path)
      }
      const old = previous.get(path)
      if (mod.mappers.size !== (old?.size ?? 0) || [...mod.mappers].some((pos) => !old?.has(pos)))
        changed.add(path)
      previous.delete(path)
    }
    for (const path of previous.keys()) changed.add(path)
    return changed
  }

  function plan(file: string, dev = false) {
    const mod = modules.get(file)
    if (!mod || !appFiles.has(file)) return
    const screen = screens.get(file)
    const factories = dev ? project.factories(file) : undefined
    if (!screen && (!file.endsWith(".ts") || (!mod.mappers.size && !factories?.size))) return
    return {
      file,
      mappers: mod.mappers,
      ...(screen && { graph: screen, states: screen.states, resources: screen.resources }),
      ...(factories && (screen || factories.size) && { factories }),
    }
  }
  return {
    entry,
    modules,
    screens,
    plan,
    update,
    appFiles,
    source: project.source,
    close: project.close,
  }
}
