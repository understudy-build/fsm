import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { createServer } from "vite"
import { expect, it } from "vitest"

import { fsm } from "../src/vite.js"

async function open(files: Record<string, string>) {
  const root = mkdtempSync(resolve(".test-dev-"))
  const write = (name: string, text: string) => writeFileSync(resolve(root, name), text)
  write(
    "tsconfig.json",
    JSON.stringify({
      extends: "../tsconfig.json",
      compilerOptions: { jsxImportSource: "@understudy-build/fsm/dom" },
      include: ["*.tsx", "*.ts"],
    }),
  )
  write("routes.ts", 'export const screens = [() => import("./a.js"), () => import("./b.js")]')
  for (const [name, text] of Object.entries(files)) write(name, text)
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
  return {
    load: (name: string) => client.transformRequest("/" + name),
    async edit(name: string, text: string) {
      write(name, text)
      const file = resolve(root, name)
      await client.pluginContainer.watchChange(file, { event: "update" })
      client.moduleGraph.onFileChange(file)
    },
    async close() {
      await server.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

it("rechecks unopened routes through a shared type re-export and keeps each diagnostic at its source", async () => {
  const model = `import * as f from "@understudy-build/fsm"
    export const light = f.machine("off", {off:{enable:"off"}})`
  const panel = `import { machine } from "@understudy-build/fsm/dom"
    import type { light } from "./types.js"
    export function Panel({ model }: { model: typeof light }) {
      const view = machine(model)
      const { enable } = view.send
      return <>{enable && <button onClick={enable}>Turn on</button>}</>
    }`
  const { load, edit, close } = await open({
    "model.ts": model,
    "types.ts": 'export type { light } from "./model.js"',
    "a.tsx": panel,
    "b.tsx": "\n\n" + panel,
  })
  try {
    await expect(load("routes.ts")).resolves.toBeDefined()
    await edit("model.ts", model.replace('enable:"off"}', 'enable:"on"},on:{disable:"off"}'))
    await expect(load("routes.ts")).rejects.toThrow(/a.tsx:4:20 Panel does not handle "on"/)
    const both = panel.replace("</>", '{view.state === "on" && <p>On</p>}</>')
    await edit("a.tsx", both)
    await expect(load("routes.ts")).rejects.toThrow(/b.tsx:6:20 Panel does not handle "on"/)
    await edit("b.tsx", both)
    await expect(load("routes.ts")).resolves.toBeDefined()
  } finally {
    await close()
  }
})

it("refreshes the shared mapper from the first to last indexed consumer and retains unaffected screens", async () => {
  const lines = Array.from({ length: 32 }, (_, i) => "line" + i)
  const edits = `export const initial = {qty: 1, ${lines.map((key) => key + ":0").join(",")}}
    export const more = (old: typeof initial) => ({...old, qty:old.qty+1})`
  const small = `import { machine } from "@understudy-build/fsm/dom"
    import { cart } from "./cart.js"
    export function Basket(){
      const view = machine(cart)
      return <article>{view.data.qty}</article>
    }`
  const large = small.replace(
    "</article>",
    lines.map((key) => `<p>{view.data.${key}}</p>`).join("") + "</article>",
  )
  const { load, edit, close } = await open({
    "edits.ts": edits,
    "cart.ts": `import * as f from "@understudy-build/fsm"
      import { initial, more } from "./edits.js"
      export const cart = f.machine({state:"open",data:initial},{
        open:f.on(f.data<typeof initial>,{more:f.stay(more)})
      })`,
    "a.tsx": small,
    "b.tsx": small,
  })
  try {
    await load("routes.ts")
    const sibling = await load("b.tsx")
    const indexed = async () => (await load("edits.ts"))?.code.includes("update as ")
    expect(await indexed()).toBe(false)
    await edit("a.tsx", small.replace("<article>", "<article>Items "))
    expect(await load("b.tsx")).toBe(sibling)
    await edit("a.tsx", large)
    expect(await indexed()).toBe(true)
    await edit("b.tsx", large)
    await edit("a.tsx", small)
    expect(await indexed()).toBe(true)
    expect((await load("b.tsx"))?.code).toContain("fields as ")
    await edit("edits.ts", edits.replace("qty:old", '["qty"]:old'))
    expect((await load("b.tsx"))?.code).not.toContain("fields as ")
    await edit("edits.ts", edits)
    expect(await indexed()).toBe(true)
    await edit("b.tsx", small)
    expect(await indexed()).toBe(false)
  } finally {
    await close()
  }
})
