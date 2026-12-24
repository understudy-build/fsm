import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { setImmediate } from "node:timers/promises"

import { version } from "esbuild"

import { bundle } from "./bundle.mjs"

const toggle =
  'import * as f from "@understudy-build/fsm";const m=f.machine("off",{off:{flip:"on"},on:{flip:"off"}});'
const request = readFileSync("benchmarks/request.ts", "utf8")
const budgets = { toggle: 1576, actor: 3190, request: 5300 }
const fixtures = {
  toggle: toggle + 'export const initial=m.initial,flip=s=>m.step(s,"flip");',
  actor: toggle + "export const a=f.actor(m),read=()=>a.get(),flip=()=>a.view.send.flip();",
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
    assert.equal(app.get().state, "idle")
    app.view.send.load()
    assert.equal(calls.length, 1)
    assert.equal(app.get().state, "loading")
    app.view.send.cancel()
    assert.equal(calls[0].signal.aborted, true)
    assert.equal(app.get().state, "idle")
    app.view.send.load()
    assert.equal(calls.length, 2)
    calls[0].resolve("old")
    await setImmediate()
    assert.equal(app.get().state, "loading")
    assert.equal(calls[1].signal.aborted, false)
    if (outcome === "ready") calls[1].resolve("new")
    else calls[1].reject(new Error("offline"))
    await setImmediate()
    assert.deepEqual(
      app.get(),
      outcome === "ready" ? { state: "ready", data: { body: "new" } } : { state: "failed" },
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
        return { type: "redirect", url: "/bank" }
      },
    },
    { redirect: (url) => calls.push(url), payFailed: (error) => calls.push(error) },
  )
  try {
    app.view.send.pay({ invoice: "invoice" })
    await setImmediate()
    assert.deepEqual(calls, ["invoice", "invoice", "/bank"])
    assert.equal(app.get().state, "redirecting")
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
    { clock, run: "observed" },
  )
  const leave = app.subscribe(() => {})
  app.view.send.edit({ draft: "A" })
  assert.equal(timer.ms, 1500)
  timer.fire()
  app.view.send.edit({ draft: "B" })
  leave()
  first.resolve()
  await setImmediate()
  assert.deepEqual(calls, ["A"])
  app.subscribe(() => {})
  await setImmediate()
  assert.deepEqual(calls, ["A", "B"])
  assert.equal(app.get().state, "idle")
  app.stop()
}

console.log("esbuild", version, "browser ESM, ES2022, minified, gzip -9")
for (const [name, source] of Object.entries(fixtures)) {
  const { code, minified, gzip, modules, validators } = await bundle(source, {
    loader: name === "request" ? "ts" : "js",
  })
  console.log("current", name.padEnd(10), minified, "minified", gzip, "gzip")
  if (name in budgets) assert(gzip <= budgets[name], name + " exceeds " + budgets[name] + " bytes")
  const validated = name === "payment" || name === "autosave"
  assert.deepEqual(validators, validated ? ["valibot"] : [], name)
  assert.equal(modules.includes("schema.js"), validated, name)
  if (name === "request") {
    for (const id of ["workers", "wait", "work", "child", "binding", "simulate", "verify"])
      assert(!modules.includes(id + ".js"), id + " included in request")
    assert.doesNotMatch(
      code,
      /setTimeout|waitFor|Missing output handler|~standard|ValidationError|~run|ZodError/,
    )
  }
  // Identical bundles still need independent module-level actors in Node's ESM cache.
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  const api = await import(`${url}#${name}`)
  if (name === "request") await exercise(api.start)
  if (name === "payment") await exercisePayment(api.createPayment)
  if (name === "autosave") await exerciseAutosave(api.autoSave)
  if (name === "toggle" || name === "actor") {
    let state = api.initial
    for (const expected of ["off", "on", "off"]) {
      assert.equal((api.a ? api.read() : state).state, expected)
      state = api.flip(state)
    }
    api.a?.stop()
  }
}
