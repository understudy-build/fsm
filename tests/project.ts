import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { onTestFinished } from "vitest"

import { outline } from "../src/facts.js"
import type { RuntimeModel } from "../src/machine.js"
import type { Request, Response } from "../src/visual/graph.js"
import { compiler } from "../src/visual/source/compiler.js"
import { project } from "../src/visual/source/project.js"
import { serve } from "../src/visual/source/serve.js"

const config = {
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    lib: ["ES2024", "DOM"],
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    paths: {
      "@understudy-build/fsm": ["./src/index.ts"],
      "@understudy-build/fsm/*": ["./src/*.ts"],
    },
  },
}

/** An app of its own on disk, with the examples it names, and the editor that listens for it. */
export async function workshop(
  files: Readonly<Record<string, string>> | readonly string[],
  {
    typescript = "typescript",
    include = ["examples"],
    caseSensitive = false,
    onCheck = () => {},
  }: {
    typescript?: string
    include?: readonly string[]
    caseSensitive?: boolean
    /** Runs each time the compiler has checked a file, while the editor still works on its answer. */
    onCheck?: () => void
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "fsm-visual-")))
  const path = (name: string) => join(root, name)
  const link = (from: string, to: string) => {
    mkdirSync(dirname(path(to)), { recursive: true })
    symlinkSync(resolve(from), path(to), "dir")
  }
  writeFileSync(path("package.json"), '{ "type": "module" }')
  writeFileSync(path("tsconfig.json"), JSON.stringify({ ...config, include }))
  mkdirSync(path("examples"))
  link("src", "src")
  link(".", "node_modules/@understudy-build/fsm")
  if (caseSensitive) {
    mkdirSync(path("node_modules/typescript"), { recursive: true })
    writeFileSync(
      path("node_modules/typescript/package.json"),
      JSON.stringify({ name: "typescript", main: "./index.cjs" }),
    )
    writeFileSync(
      path("node_modules/typescript/index.cjs"),
      `const ts = require(${JSON.stringify(resolve("node_modules", typescript))})\nmodule.exports = { ...ts, sys: { ...ts.sys, useCaseSensitiveFileNames: true } }\n`,
    )
  } else {
    link("node_modules/" + typescript, "node_modules/typescript")
  }
  link("node_modules/valibot", "node_modules/valibot")
  if (Array.isArray(files))
    for (const name of files as string[]) cpSync(join("examples", name), path("examples/" + name))
  else
    for (const [name, text] of Object.entries(files)) writeFileSync(path("examples/" + name), text)

  const tool = await compiler(root)
  const checked: typeof tool = {
    ...tool,
    check(...args) {
      const found = tool.check(...args)
      onCheck()
      return found
    },
  }
  const respond = project(checked, { root, editor: "vscode://file{file}:{line}" })
  const server = await serve(respond, { port: 0 })
  onTestFinished(async () => {
    await server.close()
    tool.close()
    rmSync(root, { recursive: true, force: true })
  })
  let loads = 0
  return {
    root,
    port: server.port,
    read: (name: string) => readFileSync(path("examples/" + name), "utf8"),
    write: (name: string, text: string) => writeFileSync(path("examples/" + name), text),
    /** The machine as the app would run it now. */
    async load(name: string, machine: string) {
      const module = (await import(`${path("examples/" + name)}?${++loads}`)) as Record<
        string,
        RuntimeModel
      >
      return outline(module[machine]!)
    },
    async post(body: string, headers: Record<string, string> = {}) {
      const reply = await fetch(`http://127.0.0.1:${server.port}/`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:5173",
          ...headers,
        },
        body,
      })
      return { status: reply.status, text: await reply.text() }
    },
    async ask(request: Request): Promise<Response> {
      return JSON.parse((await this.post(JSON.stringify(request))).text) as Response
    },
  }
}
