import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, resolve } from "node:path"
import { setImmediate } from "node:timers/promises"
import { runInNewContext } from "node:vm"

import { version } from "esbuild"
import * as v from "valibot"
import { build as vite, rolldownVersion } from "vite"

import { bundle, target } from "./bundle.mjs"
import { checkTable } from "./docs.mjs"

// Gzip bytes. Keep enough room for compression differences, but catch task reservation
// code leaking into bundles that only use timers, calls or watches.
const budgets = new Map(
  Object.entries({
    machine: 1522,
    actor: 2590,
    "machine,actor": 3640,
    "machine,after": 3860,
    "machine,task": 4060,
    "machine,task,after": 4850,
    "machine,actor,after": 5960,
    "machine,actor,task": 6160,
    "machine,after,task,actor": 6910,
    "machine,actor,child": 7041,
    "machine,actor,group,child": 7450,
    "pure child": 6780,
    "live child": 7090,
    "pure + live child": 8730,
    "machine,parallel": 6130,
    "live parallel": 9900,
    core: 8000,
    root: 49000,
    compose: 11840,
    activities: 6200,
    workflow: 2200,
    verify: 13000,
    persist: 5960,
    inspect: 13900,
    visual: 49590,
    "toggle consumer": 1576,
    "actor consumer": 3700,
    "request consumer": 6290,
    "machine,actor,call": 6080,
    "machine,actor,watch": 6500,
    "resource call": 8100,
    "resource run": 8150,
    "resource watch": 8500,
    resources: 6750,
  }),
)

const root = 'export * from "@understudy-build/fsm"'

function checkRegions(modules, contents) {
  const expected = contents === root || /\bparallel\b/.test(contents)
  for (const id of ["parallel.js", "regions.js"])
    assert.equal(modules.includes(id), expected, id + " in " + contents)
}

// Every measured bundle, so that benchmarks/report.mjs can build the same ones from another revision.
const measured = new Map()
const exceeded = []

async function measure(name, contents, options) {
  const result = await bundle(contents, options)
  const { minified, gzip, brotli } = result
  measured.set(name, { contents, options, minified, gzip, brotli })
  checkRegions(result.modules, contents)
  if (contents !== root && !options?.borrowed)
    for (const id of ["lending.js", "slot.js"])
      assert(!result.modules.includes(id), name + " / " + id)
  // Development builds remember events for `explain`. No other bundle pays for it.
  const visual = contents.includes("@understudy-build/fsm/visual")
  const inspects = contents === root || name === "inspect" || visual
  for (const id of ["journal.js", "facts.js"])
    assert.equal(result.modules.includes(id), inspects, id + " in " + contents)
  assert.equal(result.modules.includes("visual/index.js"), visual, "visual in " + contents)
  console.log(name.padEnd(27), result.minified, "minified bytes,", result.gzip, "gzipped bytes")
  const budget = budgets.get(name)
  if (gzip > budget) exceeded.push(`${name} takes ${gzip} gzipped bytes and may take ${budget}`)
  if (!result.modules.includes("child.js") && !result.modules.includes("join.js"))
    // `explain` asks the selection of children what a commit would start.
    for (const id of inspects ? ["mount.js"] : ["branches.js", "mount.js"])
      assert(!result.modules.includes(id), name + " / " + id)
  return result
}

async function roll(contents, check) {
  const input = resolve("bundle-entry.ts")
  const bundle = await vite({
    configFile: false,
    logLevel: "error",
    plugins: [
      {
        name: "entry",
        resolveId(id) {
          if (id === input) return id
        },
        load(id) {
          if (id === input) return contents
        },
      },
    ],
    build: {
      write: false,
      target,
      minify: "oxc",
      rolldownOptions: { input, preserveEntrySignatures: "strict", output: { format: "es" } },
    },
  })
  const [{ code, modules }] = bundle.output
  const included = Object.keys(modules)
    .filter((id) => modules[id].renderedLength)
    .map((id) => basename(id))
  checkRegions(included, contents)
  check?.(included)
  return code
}

// Run each minified bundle and check both possible declaration orders.
async function exercise(code, names) {
  const { machine, after, task } = await import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  )
  const activities = []
  const plans = []
  const replies = {}
  if (names.includes("after")) {
    activities.push(["deadline", after(20, "timeout")])
    plans.push("timer")
  }
  if (names.includes("task")) {
    activities.push(["save", task({ done: "saved", fail: "failed" })])
    plans.push("task")
    replies["save.done"] = "saved"
    replies["save.fail"] = "failed"
  }
  if (names.includes("after")) replies["deadline.after"] = "timeout"
  const orders = activities.length === 2 ? [activities, activities.toReversed()] : [activities]
  for (const order of orders) {
    const busy = { cancel: "idle", ...Object.fromEntries(order) }
    const model = machine("busy", { busy, idle: {}, timeout: {}, saved: {}, failed: {} })
    assert.deepEqual(model.plans.map((plan) => plan.kind).sort(), plans.toSorted())
    assert.deepEqual(model.internal.toSorted(), Object.keys(replies).sort())
    for (const [event, target] of Object.entries({ cancel: "idle", ...replies }))
      assert.equal(model.step("busy", event).state, target)
  }
}

// Browser builds can replace NODE_ENV without installing a Node process global.
const malformed = 'import {machine} from "@understudy-build/fsm"; machine("a",{a:{x:["a","a"]}})'
const development = await bundle(malformed, { mode: "development" })
assert.throws(() => runInNewContext(development.code), /Early fallback at a.x/)
const production = await bundle(malformed)
assert.doesNotMatch(production.code, /Early fallback/)
runInNewContext(production.code)

console.log("esbuild", version, "browser ESM, ES2022, gzip -9, framework peers external")
for (const names of ["machine", "machine,after", "machine,task", "machine,task,after"]) {
  const contents = "export {" + names + '} from "@understudy-build/fsm"'
  const { code, modules } = await measure(names, contents)
  assert(
    !modules.includes("lending.js") &&
      !modules.includes("call.js") &&
      !modules.includes("ask.js") &&
      !modules.includes("slot.js") &&
      !modules.includes("match.js") &&
      !modules.includes("group.js") &&
      !modules.includes("child.js") &&
      !modules.includes("nest.js") &&
      !modules.includes("position.js"),
    names,
  )
  for (const source of [code, await roll(contents)]) {
    // These validations live inside the respective activity compilers.
    assert.equal(source.includes("needs fail and exactly"), names.includes("task"), names)
    assert.equal(source.includes("needs a delay and a destination"), names.includes("after"), names)
    await exercise(source, names)
  }
}
console.log("Activity bundles passed in esbuild and Vite (Rolldown", rolldownVersion + ")")

// A declaration imports only the compiler and runner that implement it.
function exportsFor(names) {
  return `export {${names}} from "@understudy-build/fsm"`
}
const optional = ["when", "deadline", "debounce", "acquire", "batch", "watch", "call"]
for (const feature of optional) {
  const names = "machine,actor," + feature
  const { modules } = await measure(names, exportsFor(names))
  for (const other of optional)
    assert.equal(modules.includes(other + ".js"), other === feature, names + " / " + other)
  assert.equal(modules.includes("lifetime.js"), feature !== "when", names)
}

// Static namespace access must tree-shake as well as a named import.
for (const name of Object.keys(await import("@understudy-build/fsm"))) {
  const [namespace, named] = await Promise.all([
    bundle(`import * as f from "@understudy-build/fsm"; export const value = f.${name}`),
    bundle(`import { ${name} } from "@understudy-build/fsm"; export const value = ${name}`),
  ])
  assert.deepEqual(namespace.modules.toSorted(), named.modules.toSorted(), name)
  if (name === "select")
    assert.deepEqual(
      namespace.modules.filter((id) => id !== "<stdin>"),
      ["select.js"],
    )
  else assert(!namespace.modules.includes("select.js"), name + " pulled in select")
}

// Exercise the compiled public package with direct and mapped trusted transitions.
const trusted = `
  import * as f from "@understudy-build/fsm"
  const selection = f.data<{ id: string }>
  export const model = f.machine("idle", {
    idle: { select: "selected" },
    selected: f.on(selection,{ accept: f.to("accepted", ({ id }) => ({ id })) }),
    accepted: f.data<{ id: string }>,
  })
`
const plain = await bundle(trusted, { loader: "ts" })
assert(!plain.modules.includes("schema.js"))
assert.deepEqual(plain.validators, [])
for (const source of [plain.code, await roll(trusted)]) {
  assert.doesNotMatch(source, /~standard|ValidationError|ZodError|~run|~types/)
  const { model } = await import(
    "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  )
  const selected = model.next.select({ id: "1", extra: true })
  assert.equal(selected.state, "selected")
  assert.deepEqual(selected.data, { id: "1", extra: true })
  assert.deepEqual(selected.next.accept().data, { id: "1" })
}

// A bound service resolves separately in every production session.
const withService = `
  import { machine, actor, run } from "@understudy-build/fsm"
  const search = machine("idle", {
    idle: { find: "loading" },
    loading: { lookup: run(async () => "default", { done: "ready", fail: "idle" }) },
    ready: {}
  })
  export const start = options => actor(search, options)
`
const bound = await measure("bound task", withService)
for (const source of [bound.code, await roll(withService)]) {
  const { start } = await import(
    "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  )
  const app = start()
  const other = start({ tasks: { lookup: async () => "local" } })
  await Promise.all([app.view.send.find().tasks.lookup, other.view.send.find().tasks.lookup])
  assert.deepEqual(app.get(), { state: "ready", data: "default" })
  assert.deepEqual(other.get(), { state: "ready", data: "local" })
  app.stop()
  other.stop()
}

// These diagnostics belong to the implementations, so they also catch accidental
// retention of one optional feature by another in the same source module.
const features = {
  emit: "Missing output handler",
  schema: "~standard",
  waitFor: "Actor stopped",
  task: "Missing task for",
  after: "Deadline needs",
}
for (const names of [
  "actor",
  "machine,actor",
  "machine,actor,data,on",
  ...Object.keys(features).map((name) => "machine,actor," + name),
  "machine,after,task,actor",
  "machine,actor,task,waitFor",
  "machine,actor,on,to,schema,emit,refuse",
]) {
  const contents = exportsFor(names)
  const { code, modules } = await measure(names, contents)
  assert(
    !modules.includes("group.js") &&
      !modules.includes("child.js") &&
      !modules.includes("nest.js") &&
      !modules.includes("position.js"),
    names,
  )
  const imports = new Set(names.split(","))
  for (const other of optional) assert(!modules.includes(other + ".js"), names + " / " + other)
  assert.equal(modules.includes("lifetime.js"), imports.has("task") || imports.has("after"), names)
  assert.equal(modules.includes("send.js"), imports.has("task"), names)
  assert(!modules.includes("follow.js"), names)
  assert.equal(modules.includes("schema.js"), imports.has("schema"), names)
  for (const source of [code, await roll(contents)]) {
    assert.doesNotMatch(source, /~run|~types|ZodError/)
    for (const [feature, diagnostic] of Object.entries(features))
      assert.equal(source.includes(diagnostic), imports.has(feature), names + " / " + feature)
    if (imports.has("waitFor")) {
      const { actor, machine, task, waitFor } = await import(
        "data:text/javascript;base64," + Buffer.from(source).toString("base64")
      )
      const model = machine("idle", {
        idle: { load: "busy" },
        busy: task ? { read: task({ done: "done", fail: "done" }) } : { finish: "done" },
        done: {},
      })
      const app = actor(model, task ? { tasks: { read: async () => 42 } } : {})
      const run = app.view.send.load()
      const finished = waitFor(run, "done")
      if (task) assert.deepEqual(await run.tasks.read, { status: "done", value: 42 })
      else app.view.send.finish()
      assert.deepEqual(await finished, { status: "done", state: "done" })
      app.stop()
    }
    if (imports.has("task")) {
      const { actor, machine, task } = await import(
        "data:text/javascript;base64," + Buffer.from(source).toString("base64")
      )
      // User keys can coincide with private compiler and scheduler fields.
      const model = machine("idle", {
        idle: { load: "busy" },
        busy: {
          cancel: "idle",
          queue: task({ done: "idle", fail: "idle" }),
          owner: task({ done: "idle", fail: "idle" }),
        },
      })
      const first = Promise.withResolvers()
      const app = actor(model, {
        tasks: { queue: () => first.promise, owner: () => new Promise(() => {}) },
      })
      const { load } = app.view.send
      const run = load()
      assert.deepEqual(await load().tasks.owner, { status: "stale" })
      const value = { jobs: 1, status: "done", entry: "ok", project: "x", a: 2 }
      first.resolve(value)
      const settled = { queue: { status: "done", value }, owner: { status: "cancelled" } }
      assert.deepEqual(await run.settled, settled)
      const stopped = app.view.send.load()
      app.stop()
      assert.deepEqual(await stopped.settled, {
        queue: { status: "stopped" },
        owner: { status: "stopped" },
      })
    }
    if (imports.has("refuse")) {
      const { machine, actor, on, to, schema, emit, refuse } = await import(
        "data:text/javascript;base64," + Buffer.from(source).toString("base64")
      )
      const model = machine("idle", {
        idle: { edit: "editing" },
        editing: on(schema(v.object({ draft: v.string() })), {
          save: to("idle", ({ draft }) =>
            draft ? emit(undefined, { type: "save", draft }, { type: "close" }) : refuse("empty"),
          ),
        }),
      })
      const seen = []
      const app = actor(model, { onOutput: (item) => seen.push(item) })
      const rejected = app.attempt("edit", { draft: 1 })
      assert.equal(rejected.status, "refused")
      assert.equal(rejected.reason.type, "invalid")
      assert.equal(rejected.reason.state, "editing")
      assert.equal(rejected.reason.issues[0].path[0].key, "draft")
      assert.equal(app.get().state, "idle")
      app.view.send.edit({ draft: "" })
      assert.deepEqual(app.view.send.save(), { status: "refused", reason: "empty" })
      assert.deepEqual(seen, [])
      app.stop()
      const edit = actor(model, { onOutput: (item) => seen.push(item) })
      edit.attempt("edit", { draft: "hello", extra: true })
      assert.deepEqual(edit.get(), { state: "editing", data: { draft: "hello" } })
      edit.view.send.save()
      assert.deepEqual(seen, [{ type: "save", draft: "hello" }, { type: "close" }])
      edit.stop()
    }
    const schedules = imports.has("after")
    assert.equal(source.includes("setTimeout"), schedules, names)
  }
}
for (const names of ["machine,group", "machine,actor,child", "machine,actor,group,child"]) {
  const contents = exportsFor(names)
  const { modules } = await measure(names, contents)
  await roll(contents)
  assert.equal(modules.includes("group.js"), names.includes("group"), names)
  assert(!modules.includes("nest.js"), names)
  assert.equal(modules.includes("child.js"), names.includes("child"), names)
  assert.equal(modules.includes("actor.js"), names.includes("actor"), names)
}
const parent = `
  import * as f from "@understudy-build/fsm"
  const review = f.machine("open", { open: { finish: "done" }, done: {} })
  const m = f.machine("checking", {
    checking: { review: f.child(review, { done: { done: "accepted" } }) },
    accepted: {},
  })
`
const pure = `
  export const initial = f.position(m)
  export const advance = p => p.advance("review", c => c.next.finish()).position
`
const live = `
  export const a = f.actor(m), read = () => a.get().state
  export const finish = () => a.children.review.view.send.finish()
`
for (const [name, entry] of [
  ["pure child", pure],
  ["live child", live],
  ["pure + live child", pure + live],
]) {
  const contents = parent + entry
  const { code, modules } = await measure(name, contents)
  assert(modules.includes("branches.js"), name)
  assert.equal(modules.includes("actor.js"), entry.includes(live), name)
  assert.equal(modules.includes("position.js"), entry.includes(pure), name)
  assert(!modules.includes("lifetime.js"), name + " / lifetime.js")
  for (const source of [code, await roll(contents)]) {
    assert.equal(source.includes("Invalid maxSteps"), entry.includes(live), name)
    assert.doesNotMatch(source, /\bAbortController\b|Unknown (task|watch|child) binding/)
    const api = await import(
      "data:text/javascript;base64," + Buffer.from(source).toString("base64")
    )
    if (entry.includes(pure)) {
      assert.equal(api.advance(api.initial).state, "accepted")
      assert.equal(api.initial.children.review.state, "open")
    }
    if (entry.includes(live)) {
      assert.equal(api.read(), "checking")
      api.finish()
      assert.equal(api.read(), "accepted")
      api.a.stop()
    }
  }
}
// Regions need no child sessions, and a pure machine with regions needs no actor.
await measure("machine,parallel", exportsFor("machine,parallel"))
const overlay = `
  import * as f from "@understudy-build/fsm"
  const playback = f.machine("paused", {
    paused: { play: "playing" },
    playing: { pause: "paused", stall: "buffering" },
    buffering: { pause: "paused" },
  })
  const controls = f.machine("pinned", {
    pinned: { play: "visible" },
    visible: { pause: "pinned", hide: f.after(3000, "hidden") },
    hidden: { pause: "pinned" },
  })
  export const a = f.actor(f.machine("on", { on: f.parallel({ playback, controls }) }))
  export const read = () => a.get().data
`
const regions = await measure("live parallel", overlay)
for (const id of ["child.js", "branches.js", "mount.js", "position.js", "nest.js", "group.js"])
  assert(!regions.modules.includes(id), "parallel pulled in " + id)
for (const source of [regions.code, await roll(overlay)]) {
  const { a, read } = await import(
    "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  )
  a.view.send.play()
  a.view.children.playback.send.stall()
  assert.equal(read().playback.state, "buffering")
  assert.equal(read().controls.state, "visible")
  a.view.send.pause()
  assert.equal(read().controls.state, "pinned")
  a.stop()
}
const flat = await measure(
  "flat player",
  `
  import * as f from "@understudy-build/fsm"
  export const player=f.machine("paused", {
    paused: {play:"active.buffering"},
    active: f.group({
      "active.buffering": {ready:"active.playing", timeout:f.after(4000,"failed")},
      "active.playing": {wait:"active.buffering", seek:"active.seeking"},
      "active.seeking": {ready:"active.playing", wait:"active.buffering"},
    }, {pause:"paused", finish:"ended", error:"failed"}),
    ended: {replay:"active.buffering"},
    failed: {retry:"active.buffering"},
  })
`,
)
assert(!flat.modules.includes("nest.js"))
const { player: reference } = await import(
  "data:text/javascript;base64," + Buffer.from(flat.code).toString("base64")
)
const nested = await measure("nested player", 'export { player } from "./examples/player.ts"')
assert(nested.modules.includes("nest.js"))
assert(!nested.modules.includes("actor.js") && !nested.modules.includes("child.js"))
for (const code of [nested.code, await roll('export { player } from "./examples/player.ts"')]) {
  const { player } = await import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  )
  assert.deepEqual(player.edges, reference.edges)
  const current = player.next.play().next.ready()
  assert.equal(current.state, "active.playing")
  assert.equal(current.next.pause().state, "paused")
}
// Only the resource carries the borrowing logic. Check ordinary overloads in both bundlers.
for (const operation of ["call", "run", "watch"]) {
  const contents = exportsFor("machine,actor," + operation)
  const check = (modules) => assert(!modules.includes("lending.js"), operation)
  check((await bundle(contents)).modules)
  await roll(contents, check)
}

// A resource shared by several declarations must not force a one-operation consumer to ship all three.
const borrowed = {
  call: "say: f.stay((_, text) => f.start({write: text}, undefined)), write: f.call(link)((wire, {input}) => wire.send(input), {input: f.data})",
  run: 'read: f.run(link)(wire => wire.read(), {done: "on", fail: "on"})',
  watch: "feed: f.watch(link, f.data)((wire, {push}) => wire.listen(push), {each:f.stay()})",
}
for (const [operation, declaration] of Object.entries(borrowed)) {
  const contents = `
    import * as f from "@understudy-build/fsm"
    const link = f.resource("link", f.data)
    const model = f.machine("on", {on: {${declaration}}})
    export const open = wire => f.actor(model, {resources:{link:f.slot(wire)}})
  `
  const { code, modules } = await measure("resource " + operation, contents, { borrowed: true })
  function check(included) {
    assert(included.includes("lending.js"))
    assert.equal(included.includes("request.js"), operation === "run")
    assert.equal(included.includes("stream.js"), operation === "watch")
    assert.equal(included.includes("ask.js"), operation === "call")
  }
  check(modules)
  const rolled = await roll(contents, check)
  if (operation === "call")
    for (const source of [code, rolled]) {
      const { open } = await import(
        "data:text/javascript;base64," + Buffer.from(source).toString("base64")
      )
      const sent = []
      const app = open({ send: (text) => sent.push(text) })
      app.attempt("say", "hello")
      app.attempt("say", "hello")
      app.stop()
      assert.deepEqual(sent, ["hello", "hello"])
    }
}
const missing = `
  import * as f from "@understudy-build/fsm"
  export const model = f.machine("on", {on: {go: f.stay(() => f.start("typo", undefined))}})
`
for (const source of [(await bundle(missing)).code, await roll(missing)]) {
  const { model } = await import(
    "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  )
  assert.throws(() => model.next.go(), /has no call "typo"/)
}
// Keep the budget for the original authoring API separate from the cost of retaining every export.
const core = await measure(
  "core",
  'export {schema,ValidationError,on,data,returns,discard,after,task,run,machine,refuse,skip,start,stay,to,actor,FeedbackLoop,select} from "@understudy-build/fsm"',
)
await measure("root", root)
for (const id of ["group.js", "nest.js", "child.js", "position.js", "waitFor.js"])
  assert(!core.modules.includes(id), "core pulled in " + id)
for (const name of optional) assert(!core.modules.includes(name + ".js"), "core pulled in " + name)
// Keep the size budgets for consumers using a whole family of operations.
for (const [name, operations] of Object.entries({
  compose: "group,nest,history,child,join,parallel,position,observe",
  activities: "watch,batch,acquire,ReleaseFailed,deadline,debounce,call",
  workflow: "when,waitFor,Stopped,emit,match",
  verify: "verify,analyze,replay,mermaid,interleave,virtualClock,simulate,explore,reproduce",
  persist: "decode,tree,snapshot,asyncPersister,persister",
  inspect: "explain,record",
}))
  await measure(name, exportsFor(operations))
await measure("resources", exportsFor("call,run,watch,resource,slot"), { borrowed: true })
await measure("snapshot", exportsFor("snapshot"))
await measure("snapshot,persister", exportsFor("snapshot,persister"))
// The inspector counts everything that it needs, with the parts it shares with the app.
await measure("visual", 'export * from "@understudy-build/fsm/visual"')
for (const framework of ["react", "vue", "svelte", "solid"]) {
  const adapter = "@understudy-build/fsm/" + framework
  const { code, modules: included } = await measure(
    framework + " machine + useMachine",
    'export {machine} from "@understudy-build/fsm"; export {useMachine} from "' + adapter + '"',
  )
  assert.doesNotMatch(code, /\bwaitFor\b|Internal event/)
  assert.equal(included.includes("follow.js"), framework === "react", adapter)
  for (const id of ["group.js", "nest.js", "child.js", "lifetime.js", "position.js"])
    assert(!included.includes(id), adapter + " pulled in " + id)
  const { modules } = await measure(
    framework + " useActor",
    'export {useActor} from "' + adapter + '"',
  )
  assert(
    !modules.includes("session.js") && !modules.includes("work.js"),
    adapter + " pulled in actor creation",
  )
}
async function exerciseRequest(start) {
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
  assert.equal(app.get().state, "saved")
  app.stop()
}

const toggle =
  'import * as f from "@understudy-build/fsm";const m=f.machine("off",{off:{flip:"on"},on:{flip:"off"}});'
const consumers = [
  ["toggle consumer", toggle + 'export const initial=m.initial,flip=s=>m.step(s,"flip");'],
  [
    "actor consumer",
    toggle + "export const a=f.actor(m),read=()=>a.get(),flip=()=>a.view.send.flip();",
  ],
  ["request consumer", readFileSync("benchmarks/request.ts", "utf8"), { loader: "ts" }],
]
for (const [name, source, options] of consumers) {
  const { code, modules, validators } = await measure(name, source, options)
  assert.deepEqual(validators, [], name)
  assert.equal(modules.includes("schema.js"), false, name)
  if (name === "request consumer") {
    for (const id of ["workers", "waitFor", "work", "child", "binding", "simulate", "verify"])
      assert(!modules.includes(id + ".js"), id + " included in request")
    assert.doesNotMatch(
      code,
      /setTimeout|waitFor|Missing output handler|~standard|ValidationError|~run|ZodError/,
    )
  }
  // Identical bundles still need independent module-level actors in Node's ESM cache.
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  const api = await import(`${url}#${encodeURIComponent(name)}`)
  if (name === "request consumer") {
    await exerciseRequest(api.start)
  } else {
    let state = api.initial
    for (const expected of ["off", "on", "off"]) {
      assert.equal((api.a ? api.read() : state).state, expected)
      state = api.flip(state)
    }
    api.a?.stop()
  }
}

for (const name of ["payment", "auto-save", "search", "scoreboards", "editor", "checkout"]) {
  const { code, modules, validators } = await measure(
    name,
    'export * from "./examples/' + name + '.ts"',
  )
  if (name === "payment" || name === "auto-save") {
    assert.deepEqual(validators, ["valibot"], name)
    assert.equal(modules.includes("schema.js"), true, name)
    const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64")
    const api = await import(`${url}#${name}`)
    if (name === "payment") await exercisePayment(api.createPayment)
    else await exerciseAutosave(api.autoSave)
  }
}
const socket = await measure("joined children", 'export {socket} from "./examples/socket.ts"')
assert(!socket.modules.includes("codec.js") && !socket.modules.includes("simulate.js"))
await measure("joined children + storage", 'export {store} from "./examples/socket-store.ts"')
await measure(
  "React autosave editor",
  'export { DraftEditor } from "./examples/auto-save-react.tsx"',
)
const editor = await measure(
  "React editor with child",
  'export { Editor } from "./examples/editor-react.tsx"',
)
assert(editor.modules.includes("child.js"))
assert.doesNotMatch(editor.code, /\bwaitFor\b/)

mkdirSync("artifacts", { recursive: true })
writeFileSync("artifacts/sizes.json", JSON.stringify([...measured]))
assert.deepEqual(exceeded, [], "Bundles exceed their budgets")

// The rows of the table in docs/design.md, and the bundles they state.
const documented = {
  "`machine`": "machine",
  "`machine`, `actor`": "machine,actor",
  "`machine`, `actor`, `data`, `on`": "machine,actor,data,on",
  "`machine`, `actor`, `schema` (validator excluded)": "machine,actor,schema",
  "Call on a borrowed connection": "resource call",
  "Run on a borrowed connection": "resource run",
  "Watch on a borrowed connection": "resource watch",
  "Resource helpers together": "resources",
  "`machine`, `actor`, `call`": "machine,actor,call",
  "`machine`, `actor`, `task`": "machine,actor,task",
  "`machine`, `actor`, `task`, `after`": "machine,after,task,actor",
  "`machine`, `actor`, `waitFor`": "machine,actor,waitFor",
  "`machine`, `actor`, `emit`": "machine,actor,emit",
  "`machine`, `actor`, `task`, `waitFor`": "machine,actor,task,waitFor",
  "`machine`, `actor`, `watch`": "machine,actor,watch",
  "`machine`, `actor`, `batch`": "machine,actor,batch",
  Toggle: "toggle consumer",
  "Toggle with actor": "actor consumer",
  "`benchmarks/request.ts`": "request consumer",
  "Lookup via `run` with an inferred result": "bound task",
  "Flat player with `group`": "flat player",
  "Nested player with `nest`": "nested player",
  "Review child via `position`": "pure child",
  "Review child via `actor`": "live child",
  "Review child via both APIs": "pure + live child",
  "`machine` with `parallel`": "machine,parallel",
  "Two regions with a timer via `actor`": "live parallel",
  "React `useActor`": "react useActor",
  "Solid `useActor`": "solid useActor",
  "Svelte `useActor`": "svelte useActor",
  "Vue `useActor`": "vue useActor",
  "Solid `machine` + `useMachine`": "solid machine + useMachine",
  "Svelte `machine` + `useMachine`": "svelte machine + useMachine",
  "Vue `machine` + `useMachine`": "vue machine + useMachine",
  "React `machine` + `useMachine`": "react machine + useMachine",
  "`examples/auto-save.ts` (incl. Valibot)": "auto-save",
  "`examples/payment.ts` (incl. Valibot)": "payment",
  "React autosave editor (incl. Valibot)": "React autosave editor",
  "React editor with child (incl. Valibot)": "React editor with child",
  "Flat machine authoring and actor APIs": "core",
  "All `@understudy-build/fsm` exports": "root",
  "Composition helpers together": "compose",
  "Activity helpers together": "activities",
  "Workflow helpers together": "workflow",
  "Verification helpers together": "verify",
  "Inspection helpers together": "inspect",
  "All `@understudy-build/fsm/visual` exports (incl. `inspect` and `verify`)": "visual",
  "`snapshot`": "snapshot",
  "`snapshot` + `persister`": "snapshot,persister",
  "Persistence helpers together": "persist",
}
checkTable(
  "### Entry points and example workloads",
  Object.fromEntries(
    Object.entries(documented).map(([label, name]) => {
      const { minified, gzip, brotli } = measured.get(name)
      return [label, { Minified: minified, Gzip: gzip, Brotli: brotli }]
    }),
  ),
  // The compressors ship with Node, so a Node release can move their output by a few bytes.
  { Gzip: 0.01, Brotli: 0.01 },
)
