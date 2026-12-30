import type { EnvironmentModuleNode, Plugin } from "vite"

import { coverage } from "./compiler/coverage.js"
import { compile } from "./compiler/lower.js"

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

/** Compile native TSX and check each mounted actor's state coverage. */
export function fsm(): Plugin {
  let root: string
  let project: ReturnType<typeof coverage> | undefined
  const views = new Set<string>()
  function reset() {
    project?.close()
    project = undefined
  }
  return {
    name: "fsm",
    enforce: "pre",
    configResolved(config) {
      root = config.root
    },
    watchChange(file) {
      reset()
      if (this.environment.mode !== "dev") return
      // Vite normally reuses a parent's transform after an imported child
      // changes. The child can supply the parent's only evidence for a state.
      const graph = this.environment.moduleGraph
      const affected = new Set(graph.getModulesByFile(file))
      const invalidated = new Set<EnvironmentModuleNode>()
      for (const module of affected) {
        for (const parent of module.importers) affected.add(parent)
        if (module.file && views.has(module.file)) graph.invalidateModule(module, invalidated)
      }
    },
    closeBundle() {
      reset()
      views.clear()
    },
    transform(code, file) {
      if (!file.endsWith(".tsx") || file.startsWith("\0") || file.includes("/node_modules/")) return
      const target = pragma(code)
      if (target && target !== runtime) return

      const analysis = (project ??= coverage(root))
      if (!target && analysis.jsxImportSource(file) !== runtime) return
      if (this.environment.mode === "dev") views.add(file)
      for (const diagnostic of analysis.check(file)) {
        const { message, pos } = diagnostic
        if (diagnostic.level === "error") this.error(message, pos)
        this.warn(message, pos)
      }
      return compile(code, {
        file,
        resources: analysis.resources(file),
        states: analysis.states(file),
        ...(this.environment.mode === "dev" && { factories: analysis.factories(file) }),
      })
    },
  }
}
