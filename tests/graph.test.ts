// @vitest-environment happy-dom
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { fireEvent, screen } from "@testing-library/dom"
import { build } from "vite"
import { expect, it } from "vitest"

import { application } from "../src/compiler/graph.js"
import { fsm } from "../src/vite.js"

function fixture({ lines = 0, copies = 0, handlers = 0 } = {}) {
  const root = mkdtempSync(resolve(".test-graph-"))
  const keys = Array.from({ length: lines }, (_, i) => "line" + i)
  function write(file: string, text: string) {
    writeFileSync(resolve(root, file), text)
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
    "edits.ts",
    `
    export type Cart = { qty:number; tax:number; shipping:number; ${keys.map((key) => key + ":number").join(";")} }
    export function more(old:Cart) {return {...old, qty:old.qty+1}}
    export const fees = (old:Cart) => ({...old, tax:3, shipping:5})
    export const remove = (old: Map<number,number>, id:number) => {
      const copy = new Map(old)
      copy.delete(id)
      return copy
    }
    export const opaque = (old: Cart, field: keyof Cart) => ({...old, [field]:100})
  `,
  )
  write(
    "model.ts",
    `
    import * as f from "@understudy-build/fsm"
    import {more,fees,opaque,remove,type Cart} from "./edits.js"
    const change = f.stay
    export const cart = f.machine({state:"open",data:{qty:1,tax:2,shipping:4,${keys.map((key) => key + ":0").join(",")}}},{
      open:f.on(f.data<Cart>,{more:change(more),fees:f.to("open",fees),replace:f.stay(opaque)})
    })
    export const stock = f.machine({state:"ready",data:new Map([[1,2],[2,5]])},{
      ready:f.on(f.data<Map<number,number>>,{remove:change(remove)})
    })
  `,
  )
  write(
    "lazy.tsx",
    `
    import { machine } from "@understudy-build/fsm/dom"
    import {stock} from "./model.js"
    export function Stock(){
      const view = machine(stock)
      return <output>Stock {view.data.size}</output>
    }
  `,
  )
  write(
    "app.tsx",
    `
    import * as f from "@understudy-build/fsm"
    import { actor, mount, batch } from "@understudy-build/fsm/dom"
    import { cart } from "./model.js"
    const session = f.actor(cart)
    const calls:number[]=[]
    function amount(n:number){calls.push(n);return n}
    function Basket(){
      const view = (actor(session))
      const {data: prices} = view
      const subtotal = amount(view.data.qty)
      return <section>
        <output>{subtotal} + {amount(view.data.tax)} + {amount(prices.shipping)}</output>
        ${keys.map((key) => `<span>{view.data.${key}}</span>`).join("\n")}
        ${Array.from({ length: copies }, (_, i) => `<span>{view.data.tax * ${i + 1}}</span>`).join("\n")}
        ${Array.from({ length: handlers }, (_, i) => `<button onClick={()=>amount(view.data.tax * ${i + 1})}>Tax ${i + 1}</button>`).join("\n")}
        <button onClick={view.send.more}>Add</button>
        <button onClick={view.send.fees}>Fees</button>
        <button onClick={()=>view.send.replace("shipping")}>Replace</button>
        <button onClick={()=>batch(()=>{session.view.send.more();session.view.send.fees()})}>Both</button>
      </section>
    }
    export function run(){
      const close = mount(document.body,()=> <Basket/>)
      return {close(){close();session.stop()},calls}
    }
    export const load = () => import("./lazy.js")
  `,
  )
  return {
    root,
    file: resolve(root, "app.tsx"),
    close: () => rmSync(root, { recursive: true, force: true }),
  }
}

it("links each actor to its own imported writes and follows derived bindings without loading a lazy screen", () => {
  const { root, file, close } = fixture()
  const graph = application(root)
  try {
    graph.entry(file)
    const lazy = resolve(root, "lazy.tsx")
    expect(graph.modules.get(file)?.imports.get(lazy)).toBe("lazy")
    const basket = graph.screens.get(file)!
    const [id] = basket.actors.keys()
    const origin = basket.actors.get(id!)!
    expect(origin.transitions.map((t) => t.write)).toMatchObject([
      { kind: "fields", fields: ["qty"] },
      { kind: "fields", fields: ["tax", "shipping"] },
    ])
    const [stock] = graph.screens.get(lazy)!.actors.values()
    expect(stock!.transitions.map((t) => t.write)).toMatchObject([{ kind: "key", key: "id" }])
    expect([...basket.positions.values()]).toContainEqual(
      expect.objectContaining({
        kind: "text",
        inputs: [
          { source: id, path: ["data", "qty"], via: [expect.any(Number)], states: ["open"] },
        ],
      }),
    )
  } finally {
    graph.close()
    close()
  }
})

const forms = [
  { name: "three fields", lines: 0, indexed: false },
  { name: "sixteen fields", lines: 13, indexed: true },
  { name: "repeated bindings", copies: 28, indexed: true },
  { name: "callback captures", handlers: 28, indexed: false },
]

it.each(forms)("updates $name after a skipped snapshot", async (form) => {
  const { root, file, close } = fixture(form)
  try {
    const graph = application(root)
    try {
      graph.entry(file)
      expect(graph.screens.get(file)!.reads.size).toBe(form.indexed ? 1 : 0)
    } finally {
      graph.close()
    }
    const built = await build({
      root,
      configFile: false,
      plugins: [fsm()],
      logLevel: "error",
      resolve: { tsconfigPaths: true },
      define: { "process.env.NODE_ENV": '"production"' },
      build: { write: false, lib: { entry: file, formats: ["iife"], name: "basket" } },
    })
    if (!Array.isArray(built) || !built[0]) throw new Error("Missing browser bundle")
    const { output } = built[0]
    // Evaluate only the local production fixture above.
    // eslint-disable-next-line typescript/no-implied-eval
    const app = new Function(output[0].code + "\nreturn basket.run()")() as {
      calls: number[]
      close: () => void
    }
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
    try {
      const bill = screen.getByRole("status")
      expect(bill.textContent).toBe("1 + 2 + 4")
      app.calls.length = 0
      click("Add")
      expect(bill.textContent).toBe("2 + 2 + 4")
      expect(app.calls).toEqual([2])
      click("Replace")
      expect(bill.textContent).toBe("2 + 2 + 100")
      click("Both")
      expect(bill.textContent).toBe("3 + 3 + 5")
      click("Add")
      expect(bill.textContent).toBe("4 + 3 + 5")
      click("Fees")
      expect(screen.getByRole("status")).toBe(bill)
    } finally {
      app.close()
    }
  } finally {
    close()
  }
})
