import type { EnvironmentModuleNode, Plugin } from "vite"

import { application } from "./compiler/graph.js"
import { compile } from "./compiler/lower.js"

/** Compile native TSX and check each mounted actor's state coverage. */
export function fsm(): Plugin {
  let root: string
  let project: ReturnType<typeof application> | undefined
  const entries = new Map<string, Set<string>>()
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
    watchChange(file, { event }) {
      if (this.environment.mode !== "dev") {
        reset()
        entries.clear()
        return
      }
      let affected: Set<string> | undefined
      if (event === "update" && project) {
        try {
          affected = project.update(file, entries)
        } catch {
          // A half-written file can fail to parse. Let Vite's normal transform
          // report it against the current source, and discard partial plans.
          reset()
        }
      }
      if (!affected) {
        reset()
        affected = new Set([file])
        for (const files of entries.values()) for (const path of files) affected.add(path)
      }
      if (event === "delete") entries.delete(file)
      const graph = this.environment.moduleGraph
      const invalidated = new Set<EnvironmentModuleNode>()
      for (const path of affected)
        for (const module of graph.getModulesByFile(path) ?? [])
          graph.invalidateModule(module, invalidated)
    },
    closeBundle() {
      reset()
      entries.clear()
    },
    transform(code, file) {
      if (!/\.tsx?$/.test(file) || file.startsWith("\0") || file.includes("/node_modules/")) return
      const dev = this.environment.mode === "dev"
      const entry =
        this.environment.mode === "dev"
          ? ![...(this.environment.moduleGraph.getModulesByFile(file) ?? [])].some(
              (mod) => mod.importers.size,
            )
          : this.getModuleInfo(file)?.isEntry
      if (!entry && !file.endsWith(".tsx") && !project?.modules.has(file) && !entries.size) return
      if (!project) {
        project = application(root)
        for (const name of entries.keys()) entries.set(name, project.entry(name))
      }
      if (!project.appFiles.has(file) && (entry || file.endsWith(".tsx"))) {
        const files = project.entry(file)
        if ([...files].some((path) => project?.screens.has(path))) entries.set(file, files)
      }
      // A lazy route may never hit Vite's transform hook during development.
      // Report its diagnostic at the original call without importing the route.
      if (dev)
        for (const path of entries.get(file) ?? []) {
          if (path === file) continue
          const failure = project.screens.get(path)?.issues.find((issue) => issue.level === "error")
          if (failure) {
            const source = project.source(path)
            const { line, character } = source.getLineAndCharacterOfPosition(failure.pos)
            this.error({
              message: `${path}:${line + 1}:${character + 1} ${failure.message}`,
              loc: { file: path, line: line + 1, column: character },
            })
          }
        }
      const screen = project.screens.get(file)
      if (screen)
        for (const { message, pos, level } of screen.issues) {
          if (level === "error") this.error(message, pos)
          this.warn(message, pos)
        }
      const plan = project.plan(file, dev)
      if (plan) return compile(code, plan)
      return
    },
  }
}
