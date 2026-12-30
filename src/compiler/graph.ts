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

type Module = {
  source: ts.SourceFile
  imports: Map<string, "static" | "lazy">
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
    modules.set(file, { source, imports, native, mappers: new Set() })
    if (file.endsWith(".tsx") && !native) return
    for (const spec of source.imports) {
      if (!ts.isStringLiteralLikeNode(spec) || spec.text.startsWith("@understudy-build/fsm"))
        continue
      const node = spec.parent
      const lazy = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
      if (
        !lazy &&
        !(
          ts.isImportDeclaration(node) &&
          node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword
        ) &&
        !(ts.isExportDeclaration(node) && !node.isTypeOnly)
      )
        continue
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
      if (imports.get(path) !== "static") imports.set(path, lazy ? "lazy" : "static")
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
      const tree = syntax(target.source.text, file)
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

  function screen(file: string, mod: Module) {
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
    if (analysis.states.size) visit(mod.source)
    const tree = syntax(mod.source.text, file)
    const graph = bindings(tree, { actors, resources: analysis.resources })
    for (const [id, actor] of actors)
      for (const edit of actor.transitions)
        if (edit.write.kind === "key" || graph.reads.has(id))
          modules.get(edit.file)!.mappers.add(edit.pos)
    return { ...analysis, ...graph, actors }
  }

  function entry(file: string) {
    discover(file)
    const reachable = new Set([file])
    for (const path of reachable) {
      const mod = modules.get(path)
      if (!mod) continue
      for (const child of mod.imports.keys()) reachable.add(child)
      if (mod.native && !screens.has(path)) screens.set(path, screen(path, mod))
    }
    if ([...reachable].some((path) => screens.has(path)))
      for (const path of reachable) appFiles.add(path)
    return reachable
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
  return { entry, modules, screens, plan, close: project.close }
}
