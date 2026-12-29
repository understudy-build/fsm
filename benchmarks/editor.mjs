import { spawn } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { compilers } from "./types.mjs"

// How long an editor waits for completions after `send.`, by the number of states in the machine. Every
// request follows an edit, as when somebody types. Run after building.

/** The longest wait after an edit in milliseconds, on a CI machine. */
const budgets = {
  ts5: { 10: 500, 50: 1_000, 300: 12_000 },
  ts6: { 10: 500, 50: 1_000, 300: 12_000 },
  typescript: { 10: 250, 50: 500, 300: 3_000 },
}
const sizes = [10, 50, 300]
const edits = 7

function source({ states, typed }) {
  const rows = Array.from(
    { length: states },
    (_, n) => `  s${n}: f.on(row, { run${n}: "s${(n + 1) % states}", reset: "s0" }),`,
  )
  return `import * as f from "@understudy-build/fsm"
const row = f.data<{ id: string }>
export const flow = f.machine({ state: "s0", data: { id: "a" } }, {
${rows.join("\n")}
})
const { view } = f.actor(flow)
const typed = "${"x".repeat(typed)}"
if (view.is("s7")) view.send.`
}
const wanted = ["run7", "reset"]

const compilerOptions = {
  strict: true,
  exactOptionalPropertyTypes: true,
  noUncheckedIndexedAccess: true,
  target: "ES2022",
  module: "NodeNext",
  types: [],
  noEmit: true,
  skipLibCheck: true,
}

/** TypeScript 5 and 6 answer through their language service. */
function service(compiler, dir) {
  const ts = createRequire(import.meta.url)(compiler)
  const file = join(dir, "flow.ts")
  let text = ""
  let version = 0
  const { options } = ts.convertCompilerOptionsFromJson(compilerOptions, dir)
  const languages = ts.createLanguageService({
    getCompilationSettings: () => options,
    getScriptFileNames: () => [file],
    getScriptVersion: (name) => (name === file ? String(version) : "0"),
    getScriptSnapshot(name) {
      const found = name === file ? text : ts.sys.readFile(name)
      return found === undefined ? undefined : ts.ScriptSnapshot.fromString(found)
    },
    getCurrentDirectory: () => dir,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  })
  return {
    async complete(next) {
      text = next
      version++
      const found = languages.getCompletionsAtPosition(file, text.length, {})
      return found?.entries.map(({ name }) => name) ?? []
    },
    close: () => languages.dispose(),
  }
}

/** TypeScript 7 answers as a language server. */
async function server(compiler, dir) {
  const child = spawn(
    process.execPath,
    [resolve("node_modules", compiler, "bin/tsc"), "--lsp", "--stdio"],
    { cwd: dir, stdio: ["pipe", "pipe", "ignore"] },
  )
  const waiting = new Map()
  let buffer = Buffer.alloc(0)
  const write = (message) => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message })
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
  }
  child.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      const start = buffer.indexOf("\r\n\r\n") + 4
      const length = Number(/Content-Length: (\d+)/i.exec(buffer.toString("latin1", 0, start))?.[1])
      if (start < 4 || buffer.length < start + length) return
      const message = JSON.parse(buffer.toString("utf8", start, start + length))
      buffer = buffer.subarray(start + length)
      if (!message.method) waiting.get(message.id)?.(message)
      // The server also asks about settings and capabilities. The defaults will do.
      else if (message.id !== undefined)
        write({
          id: message.id,
          result:
            message.method === "workspace/configuration"
              ? message.params.items.map(() => null)
              : null,
        })
    }
  })
  let ids = 0
  let stopped = false
  child.once("exit", () => {
    if (!stopped) throw Error(`The server of ${compiler} stopped`)
  })
  const request = (method, params) =>
    new Promise((done, fail) => {
      const id = ++ids
      waiting.set(id, ({ result, error }) => {
        waiting.delete(id)
        if (error) fail(Error(`${method}: ${error.message}`))
        else done(result)
      })
      write({ id, method, params })
    })
  const uri = pathToFileURL(join(dir, "flow.ts")).href
  await request("initialize", {
    processId: process.pid,
    rootUri: pathToFileURL(dir).href,
    capabilities: {},
  })
  write({ method: "initialized", params: {} })
  let version = 0
  return {
    async complete(text) {
      version++
      write(
        version === 1
          ? {
              method: "textDocument/didOpen",
              params: { textDocument: { uri, languageId: "typescript", version, text } },
            }
          : {
              method: "textDocument/didChange",
              params: { textDocument: { uri, version }, contentChanges: [{ text }] },
            },
      )
      const lines = text.split("\n")
      const result = await request("textDocument/completion", {
        textDocument: { uri },
        position: { line: lines.length - 1, character: lines.at(-1).length },
      })
      return (Array.isArray(result) ? result : (result?.items ?? [])).map(({ label }) => label)
    },
    close() {
      stopped = true
      child.kill()
    },
  }
}

const dir = realpathSync(mkdtempSync(join(tmpdir(), "fsm-editor-")))
try {
  const installed = join(dir, "node_modules/@understudy-build/fsm")
  mkdirSync(installed, { recursive: true })
  for (const part of ["package.json", "dist"])
    cpSync(part, join(installed, part), { recursive: true })
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions }))
  writeFileSync(join(dir, "flow.ts"), "")
  console.log("| Compiler |", sizes.map((states) => `${states} states`).join(" | "), "|")
  console.log("| --- |", sizes.map(() => "---:").join(" | "), "|")
  const chosen = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(compilers)
  for (const compiler of chosen) {
    const label = compilers[compiler]
    const editor = await (compiler === "typescript" ? server : service)(compiler, dir)
    const waits = []
    for (const states of sizes) {
      const times = []
      // The first requests load the project and compile the compiler.
      for (let typed = -2; typed < edits; typed++) {
        const text = source({ states, typed: typed + 2 })
        const start = performance.now()
        const names = await editor.complete(text)
        if (typed >= 0) times.push(performance.now() - start)
        // The events of other states are listed too, as optional ones.
        if (!wanted.every((event) => names.some((name) => name.replace("?", "") === event)))
          throw Error(`${label} completes ${names.slice(0, 20).join(", ") || "nothing"}`)
      }
      waits.push(times.sort((a, b) => a - b)[edits >> 1])
    }
    editor.close()
    console.log(`| ${label} |`, waits.map((wait) => `${Math.round(wait)} ms`).join(" | "), "|")
    for (const [index, states] of sizes.entries())
      if (waits[index] > budgets[compiler][states]) {
        console.error(`${label} exceeds ${budgets[compiler][states]} ms at ${states} states`)
        process.exitCode = 1
      }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
