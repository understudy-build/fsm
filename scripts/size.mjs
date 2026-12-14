import * as v from "valibot"
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { version } from "esbuild"
import { build as vite, rolldownVersion } from "vite"
import { bundle, target } from "./bundle.mjs"

async function measure(name, contents) {
  const result = await bundle(contents)
  console.log(name.padEnd(27), result.minified, "minified bytes,", result.gzip, "gzipped bytes")
  return result
}

async function roll(contents) {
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
  return bundle.output[0].code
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
      assert.equal(model.step("busy", event).state._tag, target)
  }
}

console.log("esbuild", version, "browser ESM, ES2022, gzip -9, framework peers external")
for (const names of ["machine", "machine,after", "machine,task", "machine,task,after"]) {
  const contents = "export {" + names + '} from "@local/fsm"'
  const { code, modules } = await measure(names, contents)
  assert(
    !modules.includes("group.js") && !modules.includes("child.js") && !modules.includes("scope.js"),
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
const optional = {
  when: "automatic.js",
  deadline: "time.js",
  debounce: "time.js",
  resource: "resource.js",
  batch: "batch.js",
}
for (const [feature, file] of Object.entries(optional)) {
  const names = "machine,actor," + feature
  const { modules } = await measure(names, "export {" + names + '} from "@local/fsm"')
  for (const other of new Set(Object.values(optional)))
    assert.equal(modules.includes(other), other === file, names + " / " + other)
  assert.equal(modules.includes("lifetime.js"), feature !== "when", names)
}

// Exercise the compiled public package with both forms of trusted state.
const trusted = `
  import * as f from "@local/fsm"
  const selection = f.state(({ id }: { id: string }) => ({ id }))
  export const model = f.machine("idle", {
    idle: { select: "selected" },
    selected: selection({ accept: f.to("accepted", ({ id }) => ({ id })) }),
    accepted: f.state<{ id: string }>()({}),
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
  assert.deepEqual(selected.state, { _tag: "selected", id: "1" })
  assert.deepEqual(selected.next.accept().state, { _tag: "accepted", id: "1" })
}

// These diagnostics belong to the implementations, so they also catch accidental
// retention of one optional feature by another in the same source module.
const features = {
  emit: "No output handler",
  schema: "~standard",
  on: "Unknown work state",
  across: "A watch needs",
  keyed: "Work keys",
  waitFor: "Actor stopped",
  task: "Missing task for",
  after: "Deadline needs",
}
for (const names of [
  "actor",
  "machine,actor",
  "machine,actor,state",
  ...Object.keys(features).map((name) => "machine,actor," + name),
  "machine,after,task,actor",
  "machine,actor,to,schema,emit,refuse,ValidationError",
]) {
  const contents = "export {" + names + '} from "@local/fsm"'
  const { code, modules } = await measure(names, contents)
  assert(
    !modules.includes("group.js") && !modules.includes("child.js") && !modules.includes("scope.js"),
    names,
  )
  const imports = new Set(names.split(","))
  for (const file of Object.values(optional)) assert(!modules.includes(file), names + " / " + file)
  const manual = ["on", "across", "keyed"].some((name) => imports.has(name))
  assert.equal(
    modules.includes("lifetime.js"),
    manual || imports.has("task") || imports.has("after"),
    names,
  )
  assert(!modules.includes("follow.js") && !modules.includes("view.js"), names)
  assert.equal(modules.includes("schema.js"), imports.has("schema"), names)
  for (const source of [code, await roll(contents)]) {
    assert.doesNotMatch(source, /~run|~types|ZodError/)
    for (const [feature, diagnostic] of Object.entries(features))
      assert.equal(source.includes(diagnostic), imports.has(feature), names + " / " + feature)
    if (imports.has("refuse")) {
      const { machine, actor, to, schema, emit, refuse, ValidationError } = await import(
        "data:text/javascript;base64," + Buffer.from(source).toString("base64")
      )
      const model = machine("idle", {
        idle: { edit: "editing" },
        editing: schema(v.object({ draft: v.string() }))({
          save: to("idle", ({ draft }) =>
            draft ? emit({}, [{ _tag: "save", draft }, { _tag: "close" }]) : refuse("empty"),
          ),
        }),
      })
      const seen = []
      const app = actor(model, { onOutput: (item) => seen.push(item) })
      assert.throws(
        () => app.send({ _tag: "edit", draft: 1 }),
        (error) => error instanceof ValidationError && error.issues[0].path[0].key === "draft",
      )
      app.send({ _tag: "edit", draft: "" })
      assert.deepEqual(app.send("save"), { _tag: "refused", reason: "empty" })
      assert.deepEqual(seen, [])
      app.stop()
      const edit = actor(model, { onOutput: (item) => seen.push(item) })
      edit.send({ _tag: "edit", draft: "hello", extra: true })
      assert.deepEqual(edit.get(), { _tag: "editing", draft: "hello" })
      edit.send("save")
      assert.deepEqual(seen, [{ _tag: "save", draft: "hello" }, { _tag: "close" }])
      edit.stop()
    }
    const schedules = ["on", "across", "keyed", "after"].some((name) => imports.has(name))
    assert.equal(source.includes("setTimeout"), schedules, names)
  }
}
const manual = 'export { machine, actor, slot } from "@local/fsm"'
for (const source of [(await measure("machine,actor,slot", manual)).code, await roll(manual)]) {
  assert.doesNotMatch(source, /Conflicting child|Unknown child state/)
}
for (const names of ["machine,group", "machine,actor,child", "machine,actor,group,child"]) {
  const { modules } = await measure(names, "export {" + names + '} from "@local/fsm"')
  assert.equal(modules.includes("group.js"), names.includes("group"), names)
  assert(!modules.includes("scope.js"), names)
  assert.equal(modules.includes("child.js"), names.includes("child"), names)
  assert.equal(modules.includes("actor.js"), names.includes("actor"), names)
}
const flat = await measure(
  "flat player",
  `
  import * as f from "@local/fsm"
  const active = f.group({
    "active.buffering": {ready:"active.playing", timeout:f.after(4000,"failed")},
    "active.playing": {wait:"active.buffering", seek:"active.seeking"},
    "active.seeking": {ready:"active.playing", wait:"active.buffering"},
  }, {pause:"paused", finish:"ended", error:"failed"})
  export const player=f.machine("paused", {
    paused: {play:"active.buffering"},
    ...active.states,
    ended: {replay:"active.buffering"},
    failed: {retry:"active.buffering"},
  })
`,
)
assert(!flat.modules.includes("scope.js"))
const { player: reference } = await import(
  "data:text/javascript;base64," + Buffer.from(flat.code).toString("base64")
)
const nested = await measure("nested player", 'export { player } from "./examples/player.ts"')
assert(nested.modules.includes("scope.js"))
assert(!nested.modules.includes("actor.js") && !nested.modules.includes("child.js"))
for (const code of [nested.code, await roll('export { player } from "./examples/player.ts"')]) {
  const { player } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"))
  assert.deepEqual(player.edges, reference.edges)
  const current = player.next.play().next.ready()
  assert.equal(current.state._tag, "active.playing")
  assert.equal(current.next.pause().state._tag, "paused")
}
for (const name of ["root", "verify", "persist"]) {
  const path = name === "root" ? "" : "/" + name
  await measure(name, 'export * from "@local/fsm' + path + '"')
}
for (const framework of ["react", "vue", "svelte", "solid"]) {
  const adapter = "@local/fsm/" + framework
  const { code, modules: included } = await measure(
    framework + " machine + useMachine",
    'export {machine} from "@local/fsm"; export {useMachine} from "' + adapter + '"',
  )
  assert.doesNotMatch(code, /\bwaitFor\b|requires a live scope/)
  assert.equal(included.includes("follow.js"), framework === "react", adapter)
  for (const id of ["group.js", "scope.js", "child.js", "lifetime.js"])
    assert(!included.includes(id), adapter + " pulled in " + id)
  const { modules } = await measure(framework + " useActor", 'export {useActor} from "' + adapter + '"')
  assert(
    !modules.includes("actor.js") && !modules.includes("work.js"),
    adapter + " pulled in actor creation",
  )
}
for (const name of ["payment", "auto-save", "search", "scoreboards", "editor", "checkout"])
  await measure(name, 'export * from "./examples/' + name + '.ts"')
const socket = await measure("joined children", 'export {socket} from "./examples/socket.ts"')
assert(!socket.modules.includes("persist.js") && !socket.modules.includes("simulate.js"))
await measure("joined children + storage", 'export {store} from "./examples/socket-store.ts"')
await measure("React autosave editor", 'export { DraftEditor } from "./examples/auto-save-react.tsx"')
const editor = await measure(
  "React editor with child",
  'export { Editor } from "./examples/editor-react.tsx"',
)
assert(editor.modules.includes("child.js"))
assert.doesNotMatch(editor.code, /\bwaitFor\b/)
