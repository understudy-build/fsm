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
  const input = resolve("bundle-entry.mjs")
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

// A dropped compiler can leave a perfectly usable symbol with no behavior.
// Run each minified bundle and check both possible declaration orders.
async function exercise(code, names) {
  const { machine, after, task } = await import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  )
  const activities = []
  const plans = []
  const replies = {}
  if (names.includes("after")) {
    activities.push([after, [20, "timeout"]])
    plans.push("timer")
  }
  if (names.includes("task")) {
    activities.push([task, { done: "saved", fail: "failed" }])
    plans.push("task")
    replies["busy.done"] = "saved"
    replies["busy.fail"] = "failed"
  }
  if (names.includes("after")) replies["busy.after"] = "timeout"
  const orders = activities.length === 2 ? [activities, activities.toReversed()] : [activities]
  for (const order of orders) {
    const busy = { cancel: "idle", ...Object.fromEntries(order) }
    const model = machine("busy", { busy, idle: {}, timeout: {}, saved: {}, failed: {} })
    assert.deepEqual(
      model.plans.map((plan) => plan.kind),
      plans,
    )
    assert.deepEqual(model.internal, Object.keys(replies))
    for (const [event, target] of Object.entries({ cancel: "idle", ...replies }))
      assert.equal(model.step("busy", event).state._tag, target)
  }
}

console.log("esbuild", version, "browser ESM, ES2022, gzip -9, framework peers external")
for (const names of ["machine", "machine,after", "machine,task", "machine,task,after"]) {
  const contents = "export {" + names + '} from "@local/fsm"'
  const { code, modules } = await measure(names, contents)
  assert(!modules.includes("group.js") && !modules.includes("child.js"), names)
  for (const source of [code, await roll(contents)]) {
    // These validations live inside the respective activity compilers.
    assert.equal(source.includes("needs fail and exactly"), names.includes("task"), names)
    assert.equal(source.includes("needs a delay and a destination"), names.includes("after"), names)
    await exercise(source, names)
  }
}
console.log("Activity bundles passed in esbuild and Vite (Rolldown", rolldownVersion + ")")

for (const names of ["actor", "machine,actor", "machine,after,task,actor"]) {
  const { modules } = await measure(names, "export {" + names + '} from "@local/fsm"')
  assert(!modules.includes("group.js") && !modules.includes("child.js"), names)
}
for (const names of ["machine,group", "machine,actor,child", "machine,actor,group,child"]) {
  const { modules } = await measure(names, "export {" + names + '} from "@local/fsm"')
  assert.equal(modules.includes("group.js"), names.includes("group"), names)
  assert.equal(modules.includes("child.js"), names.includes("child"), names)
  assert.equal(modules.includes("actor.js"), names.includes("actor"), names)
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
  assert(!included.includes("group.js") && !included.includes("child.js"), adapter)
  const { modules } = await measure(framework + " useActor", 'export {useActor} from "' + adapter + '"')
  assert(
    !modules.includes("actor.js") && !modules.includes("work.js"),
    adapter + " pulled in actor creation",
  )
}
for (const name of ["payment", "auto-save", "search", "scoreboards", "editor"])
  await measure(name, 'export * from "./examples/' + name + '.ts"')
await measure("React autosave editor", 'export { DraftEditor } from "./examples/auto-save-react.tsx"')
const editor = await measure(
  "React editor with child",
  'export { Editor } from "./examples/editor-react.tsx"',
)
assert(editor.modules.includes("child.js"))
assert.doesNotMatch(editor.code, /\bwaitFor\b/)
