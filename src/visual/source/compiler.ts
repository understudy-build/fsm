import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join, resolve } from "node:path"

import type { Node, SourceFile } from "typescript/ast"
import type { API, Diagnostic, ProjectId, Snapshot } from "typescript/sync"

export type { Node, SourceFile }
/** The node tests that TypeScript 5, 6 and 7 all have. */
export type Syntax = Pick<
  typeof import("typescript/ast/is"),
  | "isArrayLiteralExpression"
  | "isAsExpression"
  | "isCallExpression"
  | "isExpressionWithTypeArguments"
  | "isIdentifier"
  | "isImportDeclaration"
  | "isNamedImports"
  | "isObjectLiteralExpression"
  | "isParenthesizedExpression"
  | "isPropertyAccessExpression"
  | "isPropertyAssignment"
  | "isSatisfiesExpression"
  | "isShorthandPropertyAssignment"
  | "isStringLiteral"
  | "isVariableDeclaration"
  | "isVariableStatement"
>
export type Complaint = {
  readonly file: string
  readonly start: number
  readonly message: string
}
export type Changes = Readonly<Record<"changed" | "created" | "deleted", readonly string[]>>
/** The TypeScript of the project. It reads and checks text that is not on disk yet. */
export type Compiler = {
  readonly is: Syntax
  /** Read these files again, or everything when a configuration changed. */
  readonly refresh: (changes: Changes | "all") => void
  readonly parse: (file: string, text: string) => SourceFile
  /** What is wrong in a file that holds this text, and in the files that import it. */
  readonly check: (file: string, text: string) => Complaint[]
  readonly close: () => void
}

export async function compiler(root: string): Promise<Compiler> {
  const require = createRequire(join(root, "package.json"))
  let main: string
  try {
    main = require.resolve("typescript")
  } catch {
    throw new Error(`Install typescript in ${root}. The editor reads and checks machines with it.`)
  }
  const { version } = require(main) as { version: string }
  const major = Number(version.split(".")[0])
  if (major < 5) throw new Error(`The editor needs TypeScript 5 or later, and found ${version}.`)
  return major < 7 ? classic(require(main) as Classic) : await native(require, root)
}

/** A file with those that import it, directly or not. A change in it can break only them. */
function importers(files: ReadonlyMap<string, { readonly text: string }>, file: string): string[] {
  // Names decide, not resolved paths. A file too many costs a check and changes no answer.
  const stem = (path: string) => basename(path).replace(/(\.d)?\.\w+$/, "")
  const label = (path: string) => (/^\.*$/.test(stem(path)) ? "index" : stem(path))
  const reads = [...files].map(([name, { text }]) => {
    const from = text.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']([^"'\n]+)["']/g)
    return { name, from: new Set(Array.from(from, ([, path]) => label(path!))) }
  })
  const found = new Set([file])
  for (const name of found)
    for (const item of reads)
      if (
        item.from.has(label(name)) ||
        (label(name) === "index" && item.from.has(basename(dirname(name))))
      )
        found.add(item.name)
  return [...found]
}

async function native(require: NodeJS.Require, root: string): Promise<Compiler> {
  const [{ API }, is] = (await Promise.all(
    ["sync", "ast/is"].map((path) => import(require.resolve("typescript/" + path))),
  )) as [typeof import("typescript/sync"), Syntax]
  const api: API = new API({ cwd: root })
  type Home =
    | { readonly kind: "configured"; readonly config: string }
    | { readonly kind: "synthetic"; readonly id: ProjectId }
  const homes = new Map<string, Home>()
  let base: Snapshot | undefined
  function updateBase(input: Parameters<Snapshot["update"]>[0]): Snapshot {
    const last = base
    base = last ? last.update(input) : api.createSnapshot(input)
    last?.dispose()
    return base
  }
  function findConfig(file: string): string | undefined {
    let dir = dirname(file)
    while (true) {
      const candidate = join(dir, "tsconfig.json")
      if (existsSync(candidate)) return candidate
      const parent = dirname(dir)
      if (parent === dir) return undefined
      dir = parent
    }
  }
  function ensureBase(file: string): { readonly snapshot: Snapshot; readonly home: Home } {
    let home = homes.get(file)
    if (home === undefined) {
      const near = findConfig(file)
      const above = near ? api.parseConfigFile(near) : undefined
      const refs = (above?.projectReferences ?? []).map(({ path }) =>
        path.endsWith(".json") ? path : join(path, "tsconfig.json"),
      )
      const owner = near
        ? [near, ...refs].find((path) =>
            api.parseConfigFile(path).fileNames.some((name) => name === file),
          )
        : undefined
      if (owner) {
        home = { kind: "configured", config: owner }
        updateBase({ openProjects: [owner] })
      } else {
        const created = updateBase({
          createPrograms: [{ rootFiles: [file], compilerOptions: above?.options ?? {} }],
        })
        const program = created.operation.createdPrograms?.[0]
        if (!program) throw new Error(`No TypeScript project holds ${file}.`)
        home = { kind: "synthetic", id: program.id }
      }
      homes.set(file, home)
    }
    return { snapshot: base ?? updateBase({}), home }
  }
  const write = ({ text, messageChain = [] }: Diagnostic): string =>
    [text, ...messageChain.map(write)].join("\n")
  return {
    is,
    refresh(changes) {
      if (changes === "all") {
        homes.clear()
        base?.dispose()
        base = undefined
        return
      }
      updateBase({
        fileNotifications: {
          changed: [...changes.changed],
          created: [...changes.created],
          deleted: [...changes.deleted],
        },
      })
    },
    parse(file, text) {
      const retained = api.createSourceFile(file, text)
      const { sourceFile } = retained
      retained.dispose()
      return sourceFile
    },
    check(file, text) {
      const { snapshot, home } = ensureBase(file)
      let complaints: Complaint[] = []
      api.runWithTemporaryFileUpdate(snapshot, file, text, (view) => {
        const program =
          home.kind === "configured"
            ? view.getConfiguredProject(home.config)?.program
            : view.getProgram(home.id)
        if (!program) throw new Error(`No TypeScript project holds ${file}.`)
        const files = new Map<string, SourceFile>()
        for (const name of program.getSourceFileNames())
          if (!name.includes("/node_modules/") && !name.startsWith("bundled:"))
            files.set(name, program.getSourceFile(name)!)
        complaints = importers(files, file).flatMap((name) =>
          [...program.getSyntacticDiagnostics(name), ...program.getSemanticDiagnostics(name)].map(
            (item) => ({ file: name, start: item.pos, message: write(item) }),
          ),
        )
      })
      return complaints
    },
    close() {
      base?.dispose()
      api.close()
    },
  }
}

// The published types of TypeScript 5 and 6 are not a dependency, so name the few parts in use.
type Classic = Syntax & {
  readonly ScriptTarget: { readonly Latest: number }
  readonly ScriptSnapshot: { readonly fromString: (text: string) => unknown }
  readonly sys: object & {
    readonly readDirectory: unknown
    readonly useCaseSensitiveFileNames: boolean
  }
  readonly createSourceFile: (
    file: string,
    text: string,
    target: number,
    setParents: boolean,
  ) => SourceFile
  readonly findConfigFile: (from: string, exists: (file: string) => boolean) => string | undefined
  readonly getParsedCommandLineOfConfigFile: (
    file: string,
    options: object,
    host: object,
  ) => Config | undefined
  readonly getDefaultLibFilePath: (options: object) => string
  readonly createLanguageService: (host: object) => {
    getProgram: () => Program
    dispose: () => void
  }
  readonly flattenDiagnosticMessageText: (message: unknown, newLine: string) => string
}
type Config = {
  readonly options: object
  readonly fileNames: readonly string[]
  readonly projectReferences?: readonly { readonly path: string }[]
}
type Report = { readonly start?: number; readonly messageText: unknown }
type Program = {
  readonly getSourceFiles: () => readonly { readonly fileName: string; readonly text: string }[]
  readonly isSourceFileFromExternalLibrary: (file: object) => boolean
  readonly isSourceFileDefaultLibrary: (file: object) => boolean
  readonly getSyntacticDiagnostics: (file: object) => readonly Report[]
  readonly getSemanticDiagnostics: (file: object) => readonly Report[]
}

function classic(ts: Classic): Compiler {
  let held: { file: string; text: string } | undefined
  let edits = 0
  const disk = new Map<string, string | undefined>()
  /** How often a file changed on disk. */
  const reads = new Map<string, number>()
  const services = new Map<string, ReturnType<Classic["createLanguageService"]>>()
  const parsed = new Map<string, Config | undefined>()
  function read(file: string) {
    if (file === held?.file) return held.text
    if (!disk.has(file)) disk.set(file, existsSync(file) ? readFileSync(file, "utf8") : undefined)
    return disk.get(file)
  }
  function config(path: string) {
    if (!parsed.has(path)) {
      const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} }
      parsed.set(path, ts.getParsedCommandLineOfConfigFile(path, {}, host))
    }
    return parsed.get(path)
  }
  /** The project that lists a file: the nearest configuration, or one it refers to. */
  function owner(file: string) {
    const near = ts.findConfigFile(dirname(file), existsSync)
    const above = near && config(near)
    if (!above) return undefined
    const paths = (above.projectReferences ?? []).map(({ path }) =>
      path.endsWith(".json") ? path : join(path, "tsconfig.json"),
    )
    return [near, ...paths].find((path) => config(path)?.fileNames.includes(file)) ?? near
  }
  function service(path: string, file: string) {
    const { options = {}, fileNames = [] } = (path && config(path)) || {}
    const id = fileNames.includes(file) ? path : `${path} ${file}`
    const known = services.get(id)
    if (known) return known
    const roots = new Set([...fileNames, file])
    const made = ts.createLanguageService({
      ...ts.sys,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      getCompilationSettings: () => options,
      getCurrentDirectory: () => dirname(path || file),
      getDefaultLibFileName: ts.getDefaultLibFilePath,
      getScriptFileNames: () => [...roots],
      getScriptVersion: (name: string) =>
        name === held?.file ? `edit ${edits}` : `disk ${reads.get(name) ?? 0}`,
      getScriptSnapshot(name: string) {
        const text = read(name)
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text)
      },
      fileExists: (name: string) => read(name) !== undefined,
      readFile: read,
    })
    services.set(id, made)
    return made
  }
  function hold(file: string, text: string) {
    held = { file, text }
    edits++
  }
  return {
    is: ts,
    refresh(changes) {
      if (changes !== "all" && !changes.created.length && !changes.deleted.length) {
        for (const file of changes.changed) {
          disk.delete(file)
          reads.set(file, (reads.get(file) ?? 0) + 1)
        }
        return
      }
      disk.clear()
      parsed.clear()
      for (const known of services.values()) known.dispose()
      services.clear()
    },
    parse: (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true),
    check(file, text) {
      hold(file, text)
      const program = service(owner(file) ?? "", file).getProgram()
      const files = new Map(
        program.getSourceFiles().flatMap((source) => {
          const outside =
            program.isSourceFileFromExternalLibrary(source) ||
            program.isSourceFileDefaultLibrary(source)
          return outside ? [] : [[resolve(source.fileName), source] as const]
        }),
      )
      return importers(files, file).flatMap((name) => {
        const source = files.get(name)!
        const found = [
          ...program.getSyntacticDiagnostics(source),
          ...program.getSemanticDiagnostics(source),
        ]
        return found.map(({ start = 0, messageText }) => ({
          file: name,
          start,
          message: ts.flattenDiagnosticMessageText(messageText, "\n"),
        }))
      })
    },
    close() {
      for (const known of services.values()) known.dispose()
    },
  }
}
