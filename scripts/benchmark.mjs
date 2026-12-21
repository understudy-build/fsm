import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { resolve } from "node:path"
import { setImmediate } from "node:timers/promises"
import { version } from "esbuild"
import { baselines, bundle, ranking } from "./bundle.mjs"

const toggle =
  'import * as f from "@local/fsm";const m=f.machine("off",{off:{flip:"on"},on:{flip:"off"}});'
// Only the original ranking fixture used a symbol-keyed declaration.
const original = `import * as f from "@local/fsm"
export function start(fetcher) {
  const m=f.machine("idle",{idle:{load:"loading"},loading:{cancel:"idle",
    [f.task]:f.request()({done:f.to("ready",(_,body)=>({body})),fail:"failed"})},ready:f.state({body:"string"})({}),failed:{}})
  return f.actor(m,{work:{loading:(_, {signal})=>fetcher(signal)}}).start()
}`
const request = readFileSync("benchmarks/request.ts", "utf8")
const budgets = { toggle: 1576, actor: 2756, request: 4768 }
const fixtures = {
  toggle: toggle + 'export const initial=m.initial,flip=s=>m.step(s,"flip").state;',
  actor:
    toggle + "export const a=f.actor(m).start(),read=()=>a.get(),flip=()=>a.at(a.get()._tag).flip();",
  request,
  payment: 'export * from "./examples/payment.ts"',
  autosave: 'export * from "./examples/auto-save.ts"',
}

async function exercise(start) {
  for (const outcome of ["ready", "failed"]) {
    const calls = []
    const app = start((signal) => {
      const job = Promise.withResolvers()
      calls.push({ ...job, signal })
      return job.promise
    })
    assert.equal(app.get()._tag, "idle")
    app.at("idle").load()
    assert.equal(calls.length, 1)
    assert.equal(app.get()._tag, "loading")
    app.at("loading").cancel()
    assert.equal(calls[0].signal.aborted, true)
    assert.equal(app.get()._tag, "idle")
    app.at("idle").load()
    assert.equal(calls.length, 2)
    calls[0].resolve("old")
    await setImmediate()
    assert.equal(app.get()._tag, "loading")
    assert.equal(calls[1].signal.aborted, false)
    if (outcome === "ready") calls[1].resolve("new")
    else calls[1].reject(new Error("offline"))
    await setImmediate()
    assert.deepEqual(
      app.get(),
      outcome === "ready" ? { _tag: "ready", body: "new" } : { _tag: "failed" },
    )
    app.stop()
  }
}

async function exercisePayment(createPayment) {
  const calls = []
  const app = createPayment(
    {
      async pay(invoice) {
        calls.push(invoice)
        return "challenged"
      },
      async confirm(invoice) {
        calls.push(invoice)
        return { _tag: "redirect", url: "/bank" }
      },
    },
    { redirect: (url) => calls.push(url), payFailed: (error) => calls.push(error) },
  ).start()
  try {
    app.at("idle").pay({ invoice: "invoice" })
    await setImmediate()
    assert.deepEqual(calls, ["invoice", "invoice", "/bank"])
    assert.equal(app.get()._tag, "redirecting")
  } finally {
    app.stop()
  }
}

async function exerciseAutosave(autoSave) {
  const calls = []
  const first = Promise.withResolvers()
  let timer
  const clock = {
    schedule(ms, fire) {
      timer = { ms, fire }
      return () => {
        timer = undefined
      }
    },
  }
  const app = autoSave(
    (draft) => {
      calls.push(draft)
      return first.promise
    },
    { clock },
  )
  const leave = app.subscribe(() => {})
  app.at("idle").edit({ draft: "A" })
  assert.equal(timer.ms, 1500)
  timer.fire()
  app.at("saving").edit({ draft: "B" })
  leave()
  first.resolve()
  await setImmediate()
  assert.deepEqual(calls, ["A"])
  app.start()
  await setImmediate()
  assert.deepEqual(calls, ["A", "B"])
  assert.equal(app.get()._tag, "idle")
  app.stop()
}

console.log("esbuild", version, "browser ESM, ES2022, minified, gzip -9")
async function measure({ root, revision = "current" } = {}) {
  for (const [name, source] of Object.entries(fixtures)) {
    const legacy = revision === ranking && name === "request"
    const { code, minified, gzip, modules, validators } = await bundle(legacy ? original : source, {
      root,
      loader: legacy || name !== "request" ? "js" : "ts",
    })
    console.log(revision, name.padEnd(10), minified, "minified", gzip, "gzip")
    if (!root) {
      if (name in budgets) assert(gzip <= budgets[name], name + " exceeds " + budgets[name] + " bytes")
      const validated = name === "payment" || name === "autosave"
      assert.deepEqual(validators, validated ? ["valibot"] : [], name)
      assert.equal(modules.includes("schema.js"), validated, name)
    }
    if (!root && name === "request") {
      for (const id of ["workers", "wait", "work", "child", "tree", "binding", "simulate", "verify"])
        assert(!modules.includes(id + ".js"), id + " included in request")
      assert.doesNotMatch(
        code,
        /setTimeout|waitFor|Missing output handler|~standard|ValidationError|~run|ZodError/,
      )
    }
    // Identical bundles still need independent module-level actors in Node's ESM cache.
    const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64")
    const api = await import(`${url}#${revision}/${name}`)
    if (name === "request") await exercise(api.start)
    if (name === "payment") await exercisePayment(api.createPayment)
    if (name === "autosave") await exerciseAutosave(api.autoSave)
    if (name === "toggle" || name === "actor") {
      let state = api.initial
      for (const expected of ["off", "on", "off"]) {
        assert.equal((api.a ? api.read() : state)._tag, expected)
        state = api.flip(state)
      }
      api.a?.stop()
    }
  }
}

if (process.argv.includes("--baseline")) {
  mkdirSync(".tmp", { recursive: true })
  for (const revision of baselines) {
    const root = mkdtempSync(resolve(".tmp/benchmark-"))
    try {
      const input = execFileSync("git", [
        "archive",
        revision,
        "src",
        "examples",
        "package.json",
        "tsconfig.json",
        "tsconfig.build.json",
      ])
      execFileSync("tar", ["-x", "-C", root], { input })
      execFileSync(resolve("node_modules/.bin/tsc"), ["-p", resolve(root, "tsconfig.build.json")], {
        stdio: "inherit",
      })
      await measure({ root, revision })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
}
await measure()
