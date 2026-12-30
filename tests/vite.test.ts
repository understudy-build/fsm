import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { SourceMap } from "node:module"
import { resolve } from "node:path"

import { createServer } from "vite"
import { expect, it } from "vitest"

import { fsm } from "../src/vite.js"

it("rechecks the screen on a child edit and leaves mixed React modules alone", async () => {
  const root = mkdtempSync(resolve(".test-native-"))
  function write(name: string, text: string) {
    writeFileSync(resolve(root, name), text)
  }
  write(
    "tsconfig.json",
    JSON.stringify({
      extends: "../tsconfig.json",
      compilerOptions: { jsxImportSource: "@understudy-build/fsm/dom" },
      include: ["*.tsx", "*.ts"],
    }),
  )
  write(
    "panel.tsx",
    `
    import * as f from "@understudy-build/fsm"
    import { machine } from "@understudy-build/fsm/dom"
    import { Controls } from "./controls.js"
    export const light = f.machine("off", {off:{enable:"on"}, on:{disable:"off"}})
    export function Panel() {
      const view = machine(light)
      return <Controls view={view} />
    }`,
  )
  const disable = "{disable && <button onClick={disable}>Turn off</button>}"
  const child = `
    import type { ViewOf } from "@understudy-build/fsm"
    import type { light } from "./panel.js"
    export function Controls({view}: {view: ViewOf<typeof light>}) {
      const { enable, disable } = view.send
      return <>
        {enable && <button onClick={enable}>Turn on</button>}
        ${disable}
      </>
    }`
  write("controls.tsx", child)
  write("routes.ts", 'export const open = () => import("./panel.js")')
  write(
    "react.tsx",
    `/** @jsxImportSource react */
    export function Link(props: {href: string}) { return <a {...props}>Visit</a> }`,
  )
  const server = await createServer({
    root,
    plugins: [fsm()],
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, watch: null, fs: { allow: [resolve(".")] } },
    optimizeDeps: { noDiscovery: true },
    resolve: { tsconfigPaths: true },
  })
  const client = server.environments.client
  async function edit(text: string) {
    write("controls.tsx", text)
    const file = resolve(root, "controls.tsx")
    await client.pluginContainer.watchChange(file, { event: "update" })
    client.moduleGraph.onFileChange(file)
  }
  try {
    expect((await client.transformRequest("/react.tsx"))?.code).toContain("react/jsx-dev-runtime")
    // The route stays lazy, but its source is already checkable. A change
    // to the unopened panel's child must invalidate this entry too.
    expect((await client.transformRequest("/routes.ts"))?.code).toContain("import(")
    await edit(child.replace(disable, ""))
    await expect(client.transformRequest("/routes.ts")).rejects.toThrow(
      /panel.tsx.*Panel does not handle "on"/,
    )
    await edit(child)
    await expect(client.transformRequest("/routes.ts")).resolves.toBeDefined()
    await client.transformRequest("/controls.tsx")
    await client.transformRequest("/panel.tsx")
    await edit(child.replace(disable, ""))
    await expect(client.transformRequest("/panel.tsx")).rejects.toThrow(
      'Panel does not handle "on"',
    )
    await edit(child)
    await expect(client.transformRequest("/panel.tsx")).resolves.toBeDefined()
  } finally {
    await server.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it("maps a nested callback and the following code to the original TSX", async () => {
  const { compile } = await import("../src/compiler/lower.js")
  const source = `import { actor } from "@understudy-build/fsm/dom"
export function Screen({ session }) {
  const view = actor(session)
  if (view.state === "active") {
    return <button onClick={() => view.send.stop()}>Stop</button>
  }
  return <p>{view.state}</p>
}
export function other(){ throw Error("unrelated") }`
  const file = "/project/screen.tsx"
  const { code, map } = compile(source, { file, factories: new Set() })
  const consumer = new SourceMap({ ...map, file, sourceRoot: "" })
  function locate(text: string) {
    const i = code.indexOf(text)
    expect(i).toBeGreaterThan(-1)
    const lines = code.slice(0, i).split("\n")
    return consumer.findEntry(lines.length - 1, lines.at(-1)!.length)
  }
  expect(locate(".send.stop()")).toMatchObject({
    originalSource: file,
    originalLine: 4,
    originalColumn: source.split("\n")[4]!.indexOf("() =>"),
  })
  expect(locate("unrelated")).toMatchObject({ originalLine: 8 })
  expect(map.sourcesContent).toEqual([source])
})
