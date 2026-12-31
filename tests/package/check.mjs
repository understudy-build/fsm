import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { guides } from "./guides.mjs"
import { differences, mark } from "./outputs.mjs"

const dir = mkdtempSync(join(tmpdir(), "fsm-consumer-"))
const read = (file) => readFileSync(file, "utf8")
const write = (name, body) => writeFileSync(join(dir, name), body)
// Name compilers to check only those. CI gives each one its own job.
const compilers = process.argv.length > 2 ? process.argv.slice(2) : ["ts5", "ts6", "typescript"]
const noTasks = [
  "Property 'tasks' is missing",
  "required in type '{ readonly tasks: { readonly lookup: Task<string, string, never>; }; }'",
]
const missingData = { only: "Declare the state with f.on(f.data<T>, { ... })" }
const calledData = { only: "Use f.data<T> without parentheses" }
const noSuccess = { only: "Property 'done' is missing" }
const twoRoutes = { only: "Choose 'done' for one destination or 'match' to route by result" }
const noProgress = {
  only: "For 'each', use f.task({ result: f.data<Result>, progress: f.data<Progress> }, { ... })",
}
const unknownTask = ["Unknown task 'lokup'", 'expected: "lookup"']
const busy =
  'f.machine({ state: "busy", data: "" }, { busy: f.on(f.data<string>, { lookup: f.task({ done: "ready", fail: "ready" }) }), ready: f.data<string> })'
const city = "f.data<{ city: string }>"
const misfit = (place, state = "b") =>
  `The result of ${place} does not fit what '${state}' stores. Return that data from the service, or compute it with to('${state}', (data, result) => ...)`
const unknownField = `Type '"cty"' is not assignable to type '"city"'.`
// Common mistakes and the facts their errors must state. An empty list only expects an error, and
// `only` is the single error there.
const mistakes = {
  "f.actor(search)": noTasks,
  "react.useMachine(search)": noTasks,
  "vue.useMachine(search)": noTasks,
  "solid.useMachine(search)": noTasks,
  "svelte.useMachine(search)": noTasks,
  "f.actor(parent)": ["Property 'children' is missing", "readonly box:", "readonly lookup:"],
  "f.actor(watched)": ["Property 'watch' is missing", "readonly feed:"],
  "f.actor(output)": ["Property 'onOutput' is missing"],
  "f.actor(search, {})": noTasks,
  "f.actor(bound, { maxStep: 2 })": ["Unknown option 'maxStep'", '"maxSteps"'],
  "react.useMachine(bound, { onErr: () => {} })": ["Unknown option 'onErr'", '"onError"'],
  "f.actor(parent, { children: { box: { tasks: { lookup }, onErr: () => {} } } })": [
    "Unknown option 'onErr'",
    '"onError"',
  ],
  'if (restored.status === "ok") f.actor(bound, { initial: "idle", restore: restored.value })': {
    only: "Choose either 'initial' for a fresh start or 'restore' for a saved position",
  },
  "f.data<City>()": calledData,
  'f.on(f.data<City>(), { close: "idle" })': calledData,
  'f.machine("idle", { idle: { enter: "city" }, city: f.data<City>() })': calledData,
  'f.task(f.data<City>(), { done: "ready", fail: "idle" })': calledData,
  'f.on("name", { close: "shut" })': ["DataType"],
  'f.machine("busy", { busy: { load: f.run(async () => 1, { done: "ready", fail: "ready" }) }, ready: {} })':
    ["'ready' stores data that busy.load does not have."],
  'f.machine("idle", { idle: { go: "busy" }, busy: f.on(f.data<string>, { load: f.task({ done: "full", fail: "full" }) }), full: f.data<string> })':
    [
      "'full' stores data that busy.load does not have. Compute it with to('full', (data, error) => ...)",
    ],
  'f.machine("idle", { idle: { go: "busy" }, busy: { load: f.task(f.data<number>, { done: f.to("full", (_, count) => count), fail: "idle" }) }, full: f.data<string> })':
    ["The mapper at busy.load returns other data than 'full' stores"],
  'f.machine("idle", { idle: { go: f.to("busy", (_, id: string) => ({ id })) }, busy: f.discard })':
    ["The mapper at idle.go returns data, and 'busy' stores none. Declare it with data<Data>"],
  'f.machine("idle", { idle: { go: f.to("full", async (_, id: string) => ({ id })) }, full: {} })':
    [
      "The mapper at idle.go returns a promise, and a mapper cannot wait. Await it in work such as run(service, { ... })",
    ],
  'f.machine("idle", { idle: { go: "busy" }, busy: { load: f.task({ done: (ok: boolean) => (ok ? "idle" : "busy"), fail: "idle" }) } })':
    [
      "done and fail at busy.load take a state, to(state, (data, result) => ...) or a list of them. To read the result, declare it: task(data<Result>, { ... })",
    ],
  // The result of a task goes straight to a bare destination, so no mapper is to blame.
  [`f.machine("a", { a: { load: f.task(f.data<{ x: number }>, { done: "b", fail: "a" }) }, b: ${city} })`]:
    [misfit("a.load")],
  [`f.machine("a", { a: { go: "b" }, b: f.on(${city}, { load: f.task(f.data<{ x: number }>, { input: "city", done: "c", fail: "a" }) }), c: ${city} })`]:
    [misfit("b.load", "c")],
  [`f.machine("a", { rows: group({ a: { load: f.task(f.data<{ x: number }>, { done: "b", fail: "a" }) } }), b: ${city} })`]:
    [misfit("a.load")],
  [`f.machine("on", { on: { box: child(f.machine("a", { a: { load: f.task(f.data<{ x: number }>, { done: "b", fail: "a" }) }, b: ${city} })) } })`]:
    [misfit("a.load")],
  [`f.machine("on", { on: parallel({ box: f.machine("a", { a: { load: f.task(f.data<{ x: number }>, { done: "b", fail: "a" }) }, b: ${city} }) }) })`]:
    [misfit("a.load")],
  [`void (<T,>() => f.machine("a", { a: { load: f.task(f.data<T>, { done: "b", fail: "a" }) }, b: ${city} }))`]:
    [misfit("a.load")],
  // A typo in a setting is the only error of its task.
  [`f.machine("a", { a: { go: "b" }, b: f.on(${city}, { load: f.task({ input: "cty", done: "a", fail: "a" }) }) })`]:
    { only: unknownField },
  [`f.machine("a", { a: { go: "b" }, c: ${city}, b: f.on(${city}, { load: f.task(f.data<{ city: string }>, { input: "cty", done: "c", fail: "a" }) }) })`]:
    { only: unknownField },
  [`f.machine("a", { a: { go: "b" }, c: {}, b: f.on(${city}, { load: watch<number>()({ input: "cty", each: "c" }) }) })`]:
    { only: unknownField },
  [`f.machine("a", { a: f.on(f.discard, { go: "b" }), b: f.on(${city}, { load: acquire<number>()({ input: "cty", done: "a", fail: "a" }) }) })`]:
    { only: unknownField },
  [`group({ b: f.on(${city}, { load: f.task({ input: "cty", done: "a", fail: "a" }) }) })`]: {
    only: unknownField,
  },
  [`f.machine("on", { on: parallel({ box: f.machine("a", { a: {} }) })({ load: f.task({ input: "bx", done: "on", fail: f.to("on", () => undefined) }) }) })`]:
    { only: `Type '"bx"' is not assignable to type '"box"'.` },
  [`f.machine("on", { on: parallel({ box: f.machine("a", { a: { go: "b" }, b: f.on(${city}, { load: f.task({ input: "cty", done: "a", fail: "a" }) }) }) }) })`]:
    { only: unknownField },
  [`void (<T,>() => f.machine("a", { a: { go: "b" }, b: f.on(f.data<{ city: T }>, { load: f.task({ input: "cty", done: "a", fail: "a" }) }) }))`]:
    { only: unknownField },
  [`f.machine("a", { a: { go: "b" }, b: f.on(${city}, { load: f.task({ key: "city", done: "a", fail: "a" }) }) })`]:
    {
      only: "Type 'string' is not assignable to type '(data: NoInfer<{ city: string; }>) => unknown'",
    },
  // Work names its destinations like an event does.
  ...Object.fromEntries(
    [
      'f.task({ input: "city", done: "zz", fail: "a" })',
      'f.task({ input: "city", done: "a", fail: "zz" })',
      'f.task({ input: "city", done: [f.to("a", ({ city }) => (city ? undefined : f.skip)), "zz"], fail: "a" })',
      'f.task(f.data<number>, { input: "city", done: f.to("zz", (_, count) => ({ count })), fail: "a" })',
      'f.task(f.data<"x" | "y">, { input: "city", match: { x: "zz", y: "a" }, fail: "a" })',
      'f.after(10, "zz")',
      'f.after(10, [f.to("a", ({ city }) => (city ? undefined : f.skip)), "zz"])',
      'watch<number>()({ input: "city", each: "zz" })',
      'when(({ city }) => !city, "zz")',
    ].map((work) => [
      `f.machine("a", { a: { go: "b" }, b: f.on(${city}, { load: ${work} }) })`,
      ["Unknown destination 'zz' at b.load"],
    ]),
  ),
  'f.machine("a", { a: { load: f.task({ done: "zz", fail: "a" }) } })': [
    "Unknown destination 'zz' at a.load",
  ],
  'f.machine("a", { a: { load: f.after(10, "zz") } })': ["Unknown destination 'zz' at a.load"],
  [`f.machine("a", { a: { go: "b" }, rows: group({ b: ${city} }, { load: f.task({ input: "city", done: "zz", fail: "a" }) }) })`]:
    ["Unknown destination 'zz' at b.load"],
  [`void (<T,>() => f.machine("a", { a: { go: "b" }, b: f.on(f.data<T>, { load: f.task(f.data<T>, { done: "zz", fail: "a" }) }) }))`]:
    ["Unknown destination 'zz' at b.load"],
  // Each mistake of a machine keeps its own message.
  [`f.machine("a", { a: { load: f.task(f.data<{ x: number }>, { done: "b", fail: "a" }), slow: f.after(10, "zz"), go: "yy" }, b: f.on(${city}, { next: "ww" }) })`]:
    [
      misfit("a.load"),
      "Unknown destination 'zz' at a.slow",
      "Unknown destination 'yy' at a.go",
      "Unknown destination 'ww' at b.next",
    ],
  // Mistakes that once shared a single vague message.
  'f.machine("a", { a: { load: f.task({ done: "b", fail: "b" }) }, b: { load: f.task({ done: "a", fail: "a" }) } })':
    ["Other work also has the name of a.load. Rename one, or share the work in a group"],
  'f.machine("a", { a: { go: f.to("b", (_, id: number) => {}) }, b: { go: f.to("a", (_, id: string) => {}) } })':
    ["The mapper at a.go takes other data than 'go' can carry. Give every 'go' the same type"],
  [`f.machine("a", { a: { go: "b" }, b: f.on(${city}, { go: "c" }), c: f.data<{ x: number }> })`]: [
    "'go' can carry other data than 'b' stores at a.go",
  ],
  'f.machine("a", { a: { go: ["b", "c"] }, b: {}, c: {} })': [
    "'b' at a.go always applies, so the routes after it never run. Put it last",
  ],
  'f.machine("a", { a: { go: [] } })': ["a.go has an empty list. Name at least one state"],
  [`f.machine("a", { a: { go: f.to("b", (_, name: string) => (name ? { city: name } : f.skip)) }, b: ${city} })`]:
    ["The last route at a.go returns skip, and no route follows it. Return data or refuse(reason)"],
  'f.machine({ state: "a", data: "" }, { a: f.on(f.data<string>, { load: f.task(f.data<number>, { done: f.stay(), fail: "b" }) }), b: {} })':
    ["The result of a.load does not fit what 'a' stores"],
  'f.machine("a", { a: { load: f.task({ done: "b", fail: f.to("b", (_, error: Error) => {}) }) }, b: {} })':
    ["A service can fail with anything, so the mapper at a.load must take the error as unknown"],
  'f.machine("a", { a: { load: f.task(f.data<"x">, { match: { x: "b", y: "b" }, fail: "b" }) }, b: {} })':
    ["Unknown outcome 'y' in match at a.load"],
  'f.machine("a", { a: { load: f.task({ inptu: "city", done: "b", fail: "b" }) }, b: {} })': [
    "Unknown option 'inptu' at a.load",
    "Did you mean to write 'input'?",
  ],
  'f.machine("a", { a: { go: "b" }, b: f.on(f.data<string>, { load: f.task({ input: "length", done: "a", fail: "a" }) }) })':
    [
      "input at b.load names a field, and 'b' stores no fields. Leave it out to pass the data itself",
    ],
  'f.machine("a", { a: { go: () => "b" }, b: {} })': [
    "a.go takes a state, to(state, (data, payload) => ...), a list of them, or work such as task(data<Result>, { ... })",
  ],
  'f.machine("a", { a: { load: f.after(10, "b"), "load.after": "b" }, b: {} })': [
    "The event at a.load.after has the name of a private reply. Rename it",
  ],
  'f.machine("a", { a: { go: history("rows") }, b: {} })': ["Unknown nested group 'rows' at a.go"],
  // An explicit contract reports the same mistakes in its work.
  [`f.machine<{ state: { a: void; b: { city: string } }; event: { go: void } }>()({ initial: "a", states: { a: { load: f.task(f.data<{ x: number }>, { done: "b", fail: "a" }) }, b: ${city} } })`]:
    [misfit("a.load")],
  'f.machine<{ state: { a: void }; event: { go: void }; reason: "busy" }>()({ initial: "a", states: { a: { go: f.stay(() => f.refuse("full")) } } })':
    ["The mapper at a.go refuses with a reason that the contract does not declare"],
  "react.useMachine(search, {})": noTasks,
  "vue.useMachine(search, {})": noTasks,
  "solid.useMachine(search, {})": noTasks,
  "svelte.useMachine(search, {})": noTasks,
  "react.useMachine(search, { key: 1 })": noTasks,
  "f.actor(search, { task: { lookup: count } })": ["Did you mean to write 'tasks'?"],
  "f.actor(both, { tasks: { load } })": ["Property 'children' is missing"],
  "f.actor(search, { tasks: {} })": ["Property 'lookup' is missing"],
  "f.actor(search, { tasks: { lokup: lookup } })": unknownTask,
  "react.useMachine(search, { tasks: { lookup, lokup: lookup } })": unknownTask,
  "f.actor(search, overrides)": unknownTask,
  "f.actor(search, { tasks: { lookup, lokup: untyped } })": { only: "Unknown task 'lokup'" },
  "f.actor(bound, { tasks: { lokup: undefined } })": { only: "Unknown task 'lokup'" },
  "f.actor(parent, { children: { box: { tasks: { lokup: lookup } } } })": unknownTask,
  "f.actor(parent, { children: { bxo: {} } })": ["Unknown child 'bxo'", 'expected: "box"'],
  "f.actor(watched, { watch: { fed: () => {} } })": ["Unknown watch 'fed'", 'expected: "feed"'],
  "f.actor(bound, { tasks: { lokup: lookup } })": ["Unknown task 'lokup'", '"lookup"', '"refresh"'],
  "f.actor(search, { tasks: { lookup: count } })": [
    "'Promise<number>' is not assignable to type 'Promise<string>'",
    "Type 'number' is not assignable to type 'string'.",
  ],
  "react.useMachine(search, { tasks: { lookup: count } })": [
    "'Promise<number>' is not assignable to type 'Promise<string>'",
  ],
  "f.actor(parent, { children: { box: { tasks: { lookup: count } } } })": [
    "'Promise<number>' is not assignable to type 'Promise<string>'",
  ],
  // A machine written in the call reports the same mistakes.
  [`f.actor(${busy})`]: noTasks,
  [`f.actor(${busy}, {})`]: noTasks,
  [`react.useMachine(${busy}, {})`]: noTasks,
  [`f.actor(${busy}, { tasks: { lookup: count } })`]: [
    "'Promise<number>' is not assignable to type 'Promise<string>'",
  ],
  'f.actor(f.machine("idle", { idle: { go: "laoding" }, loading: {} }), { maxSteps: 1 })': [
    "Unknown destination 'laoding' at idle.go",
  ],
  'f.machine("idle", { idle: { go: "laoding" }, loading: {} })': [
    "Unknown destination 'laoding' at idle.go",
  ],
  'f.machine("draft", { draft: { edit: "draft" } })': [
    "'draft' names its own state at draft.edit. Use stay() to update it or to('draft') to start it again",
  ],
  'f.machine("draft", { draft: f.data<string> })': [
    "'draft' needs its starting data. Write { state: 'draft', data: ... } instead of its name",
  ],
  'f.machine("idle", { idle: { submit: "saving" }, saving: { save: f.run(count, { done: "idle", fail: "idle" }) } })':
    { only: "Use f.on(f.discard, { ... }) to keep it empty" },
  'f.machine({ initial: "idle", states: { idle: { submit: "saving" }, saving: { save: f.run(count, { done: "idle", fail: "failed" }) }, failed: {} } })':
    { only: "Use f.on(f.discard, { ... }) to keep it empty" },
  'f.machine("loading", { loading: { lookup: f.run(count, { done: "ready", fail: "failed" }) }, ready: {}, failed: {} })':
    { only: "'loading' needs its starting data" },
  'f.machine("idle", { idle: { submit: f.to("loaded", () => ({ id: 42 })) }, loaded: { cancel: f.to("other", ({ id }) => id) }, other: {} })':
    missingData,
  'f.machine("idle", { idle: { submit: f.to("loaded", () => ({ id: 42 })) }, loaded: { edit: f.stay(order => ({ id: order.id })) } })':
    missingData,
  'f.machine("idle", { idle: { submit: f.to("loaded", () => ({ id: 42 })) }, loaded: { cancel: f.to("other", order => order.id) }, other: {} })':
    missingData,
  'f.run(count, { input: "city", done: "ready", fail: f.to("failed", (order, e) => order.id) })': {
    only: "Property 'id' does not exist on type",
  },
  [`f.machine("a", { a: { go: "b" }, b: f.on(${city}, { load: f.task({ input: "cty", done: "c", fail: f.to("d", () => 1) }) }), c: {}, d: {} })`]:
    { only: `Type '"cty"' is not assignable to type '"city"'.` },
  [`f.machine("a", { a: { go: "b" }, b: f.on(${city}, { load: f.run(count, { input: "city", dne: "c", fail: f.to("d", () => 1) }) }), c: {}, d: {} })`]:
    { only: "'dne' does not exist" },
  'f.run(count, { done: "ready", fail: f.to("failed", (city, error) => city.missing) })': {
    only: "Property 'missing' does not exist on type 'string'",
  },
  'f.run(count, { done: "ready" })': { only: "Property 'fail' is missing" },
  'f.run(count, { fail: "idle" })': noSuccess,
  'f.task(f.data<City>, { fail: "idle" })': noSuccess,
  'f.run(count, { done: "ready", match: { ok: "ready" }, fail: "idle" })': twoRoutes,
  'f.task(f.data<"yes" | "no">, { done: "ready", match: { yes: "ready", no: "idle" }, fail: "idle" })':
    twoRoutes,
  'f.task(f.data<"yes" | "no">, { match: { yes: "ready" }, fail: "idle" })': {
    only: "Property 'no' is missing",
  },
  'f.task({ each: "loading", done: "ready", fail: "idle" })': noProgress,
  'f.task(f.data<City>, { each: "loading", done: "ready", fail: "idle" })': noProgress,
  'f.run(count, { each: "loading", done: "ready", fail: "idle" })': noProgress,
  'f.task({ result: f.data<City>, progress: f.data<number> }, { done: "ready", fail: "idle" })': {
    only: "Handle progress with 'each' or pass only f.data<Result>",
  },
  'f.run(count, { done: f.to("ready", (city, length) => ({ city, length })) })': {
    only: "Property 'fail' is missing",
  },
  'f.run(count, { input: "city", done: "ready" })': { only: "Property 'fail' is missing" },
  'f.machine("idle", { idle: { submit: "saving" }, saving: { save: f.run(count, { done: "saved" }) }, saved: {} })':
    { only: "Property 'fail' is missing" },
  'f.machine({ state: "draf", data: "" }, { draft: f.on(f.data<string>, { send: "sent" }), sent: {} })':
    ["Name one state of this machine"],
  'f.machine({ state: "draft", data: "" }, { draft: f.on(f.data<string>, { edit: "draft" }) })': [
    "'draft' names its own state at draft.edit. Use stay() to update it or to('draft') to start it again",
  ],
  // A fault inside a generic function reads like one outside it.
  'void (<T,>() => f.machine("idle", { idle: { go: "laoding" }, loading: f.data<T> }))': [
    "Unknown destination 'laoding' at idle.go",
  ],
  'void (<T,>() => f.machine("idle", { idle: { go: "full" }, full: f.data<T>, lost: {} }))': [
    "No event leads to 'lost'",
  ],
  "void (<T,>() => f.actor(open<T>()))": [
    "Property 'tasks' is missing",
    "readonly lookup: Task<string, T, never>",
  ],
  "void (<T,>() => f.actor(open<T>(), {}))": [
    "Property 'tasks' is missing",
    "readonly lookup: Task<string, T, never>",
  ],
  'void (<T,>() => f.actor(open<T>(), { tasks: { lookup: async () => "a" } }))': [
    "Type 'string' is not assignable to type 'T'.",
  ],
  "view.match({ idle: () => 1, loading: () => 2, ready: () => 3 })": {
    only: "Handle state 'failed' or add 'otherwise'",
  },
  "view.match({ idle: () => 1, loading: ({ data }) => data, ready: () => 3 })": {
    only: "Handle state 'failed' or add 'otherwise'",
  },
  "view.match({ idle: () => 1, loading: () => 2, redy: () => 3, failed: () => 4 })": [
    "Unknown state 'redy'",
    '"ready"',
  ],
  "outcome.match({ done: ({ value }) => value })": {
    only: "Handle status 'failed' or add 'otherwise'",
  },
  "outcome.match({ success: () => 1, otherwise: () => 2 })": ["Unknown status 'success'", '"done"'],
  'view.is("redy")': [`'"redy"'`, '"idle"', '"loading"', '"ready"', '"failed"'],
  'app.attempt("search")': { only: "Pass the data for 'search' as the second argument" },
  'app.can("serach")': ["Name one public event", '"search"', '"cancel"'],
  'app.attempt("lookup.done", "Paris")': ["Name one public event", '"search"', '"cancel"'],
  'if (view.state === "idle") view.send.search(1)': [
    "Argument of type 'number' is not assignable to parameter of type 'string'.",
  ],
  // TypeScript words this error itself. It names neither the state nor the event.
  'if (view.state === "loading") view.send.search("x")': [],
}
// Names of internal types, then the machine definition and Promise signatures they expand to.
const internals = /\b(Inferred|States|Cases|Arms|GroupCheck)<|readonly search:|onfulfilled/
const run = (binary, args) => execFileSync(binary, args, { cwd: dir, stdio: "inherit" })
const execAsync = (binary, args) =>
  new Promise((done) => {
    execFile(
      binary,
      args,
      { cwd: dir, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        done({
          status: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          stdout,
          stderr,
        })
      },
    )
  })
const runAsync = async (binary, args) => {
  const result = await execAsync(binary, args)
  if (result.status !== 0) {
    throw Error(`${binary} ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`)
  }
  return result.stdout
}

try {
  execFileSync("pnpm", ["pack", "--pack-destination", dir])
  const file = readdirSync(dir).find((name) => name.endsWith(".tgz"))
  write("package.json", JSON.stringify({ name: "consumer", private: true, type: "module" }))
  run("npm", ["install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts", "./" + file])
  const installed = join(dir, "node_modules/@understudy-build/fsm")
  const manifest = JSON.parse(read(join(installed, "package.json")))
  assert.deepEqual(Object.keys(manifest.exports).sort(), [
    ".",
    "./react",
    "./solid",
    "./svelte",
    "./visual",
    "./vue",
  ])
  const help = execFileSync(join(dir, "node_modules/.bin/fsm-visual"), ["--help"], {
    encoding: "utf8",
  })
  if (!help.startsWith("Usage: fsm-visual")) throw Error("Packed editor does not start: " + help)
  write("batch.mjs", read("tests/package/batch.mjs"))
  run(process.execPath, ["--expose-gc", "batch.mjs"])
  // The consumer provides its own validators and optional framework peers.
  mkdirSync(join(dir, "node_modules/@types"), { recursive: true })
  mkdirSync(join(dir, "node_modules/@solidjs"), { recursive: true })
  for (const peer of [
    "@solidjs/web",
    "react",
    "@types/react",
    "vue",
    "solid-js",
    "svelte",
    "valibot",
    "zod",
  ]) {
    symlinkSync(resolve("node_modules", peer), join(dir, "node_modules", peer), "dir")
  }
  const consumerSource = (file) =>
    read(file)
      .replace(
        /\.\.\/src\/(index|compose|activities|workflow|verify|persist|inspect)\.js/g,
        "@understudy-build/fsm",
      )
      .replace(/\.\.\/src\/(react|solid|vue|svelte)\.js/g, "@understudy-build/fsm/$1")
      .replaceAll("../examples/", "./")
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        target: "ES2022",
        module: "NodeNext",
        jsx: "react-jsx",
        declaration: true,
        outDir: "lib",
        types: [],
      },
      include: ["*.ts", "*.tsx", "requests"],
    }),
  )
  for (const name of readdirSync("examples").filter((name) => /\.tsx?$/.test(name))) {
    write(name, read(join(installed, "examples", name)))
  }
  mkdirSync(join(dir, "requests"))
  for (const name of readdirSync("tests/integration")) {
    if (/\.tsx?$/.test(name) && !name.includes(".test."))
      write("requests/" + name, read("tests/integration/" + name))
  }
  write("request.ts", read("benchmarks/request.ts"))
  write("contracts.ts", consumerSource("tests/contracts.ts"))
  write("default-contracts.ts", consumerSource("tests/default-contracts.ts"))
  write("data-contracts.ts", consumerSource("tests/data-contracts.ts"))
  write("child-contracts.ts", consumerSource("tests/child-contracts.ts"))
  write("compatibility.ts", consumerSource("tests/compatibility.ts"))
  write("adapter-contracts.ts", consumerSource("tests/adapter-contracts.ts"))
  write("inline-contracts.ts", consumerSource("tests/inline-contracts.ts"))
  write("work-contracts.ts", consumerSource("tests/work-contracts.ts"))
  write("borrow-contracts.ts", consumerSource("tests/borrow-contracts.ts"))
  write("match-contracts.ts", consumerSource("tests/match-contracts.ts"))
  write("start-contracts.ts", consumerSource("tests/start-contracts.ts"))
  write("generic-contracts.ts", consumerSource("tests/generic-contracts.ts"))
  write("parallel-contracts.ts", consumerSource("tests/parallel-contracts.ts"))
  const inference = consumerSource("tests/inference-contracts.ts")
  write("inference-contracts.ts", inference)
  write(
    "consumer.ts",
    `
    import * as f from "@understudy-build/fsm"
    // @ts-expect-error the runtime owns sessions
    type Session = typeof f.session
    // @ts-expect-error private modules have no package subpath
    type Plan = import("@understudy-build/fsm/activity").Plan
    import {searchBox} from "./search.js"
    import {drafts} from "./auto-save.js"

    const plan=drafts.plans.find(p=>p.kind==="task")
    if (!plan || plan.name!=="save" || plan.done!=="save.done") throw Error("task plan metadata")
    // @ts-expect-error scheduler entry points are private
    void plan.bind
    // @ts-expect-error the runtime owns service registration
    void plan.manage
    if ("bind" in plan || "manage" in plan) throw Error("public scheduler method")
    const box=searchBox(async query=>[query],()=>{})
    box.view.send.search?.({query:"lake"})
    const {data:{hits}}=await f.waitFor(box,{state:"ready",signal:AbortSignal.timeout(1000)})
    if(hits[0]!=="lake") throw Error("wrong response")
    box.stop()
    const report=f.verify(drafts,{
      events:[{type:"edit",data:{draft:"A"}},{type:"edit",data:{draft:""}},"debounce.after","save.done",{type:"save.fail",data:"offline"},"retry"],
      goal: s=>s.state==="saved"
    })
    if(report.status!=="checked" || report.uncovered.length) throw Error("coverage")
    for (const edge of report.covered) {
      const step=f.replay(drafts,edge.trace).at(-1)?.step
      if(step?.status!=="accepted"||step.state!==edge.to||step.kind!==edge.kind) throw Error("replay")
    }
    console.log("Autosave",report.states,"states,",report.steps,"attempts,",report.covered.length,"edges")
  `,
  )
  // Check a second project consuming the declarations emitted by the first one.
  mkdirSync(join(dir, "downstream"))
  write("downstream/inference-contracts.ts", inference.replaceAll('from "./', 'from "../lib/'))
  write(
    "downstream/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        target: "ES2022",
        module: "NodeNext",
        types: [],
        noEmit: true,
      },
    }),
  )
  const rows = Array.from(
    { length: 320 },
    (_, n) => `s${n}:on(row,{run:"s${(n + 1) % 320}",reset:"idle"})`,
  )
  write(
    "downstream/check.ts",
    `
    import {count,build,booking,suite,release,selected,check,pipeline,run,feedRunner,review} from "../lib/work-contracts.js"
    import * as f from "@understudy-build/fsm"
    import {app as film,desk,toggle} from "../lib/parallel-contracts.js"
    toggle(film.view)
    const shown:"pinned"|"visible"|"hidden"=film.view.children.controls.state
    film.view.send.seek(4)
    // @ts-expect-error a region event keeps its data across declaration emit
    film.view.send.seek("4")
    // @ts-expect-error the services of a region survive declaration emit
    f.actor(desk)
    if (review.hasChild("form")) {
      const sent = review.advance("form", (form) => {
        if (!form.is("draft")) throw Error("expected draft")
        return form.next.send()
      })
      const accepted: "accepted" = sent.status
      const refusals: readonly "denied"[] = sent.refusals
      // @ts-expect-error the parent's typed refusal survives declaration emit
      const wrong: readonly "busy"[] = sent.refusals
    }
    const text:f.InputOf<typeof count,"loading">="Paris"
    const value:f.DataOf<typeof count,"ready">=count.next.search(text).next["lookup.done"](5).data
    // @ts-expect-error the typed phase receives a string
    count.next.search(10)
    f.actor(build,{tasks:{suite}})
    f.actor(selected,{tasks:{check,sample: async id => id.toUpperCase()}})
    // @ts-expect-error selected checks only accept a known suite
    selected.next.run({ids:["docs"]})
    // @ts-expect-error automatic refusals stay inside the rule chain
    const refused:f.ReasonOf<typeof pipeline>="skip"
    const finished:import("@understudy-build/fsm").OutputOf<typeof pipeline>={type:"finished"}
    void feedRunner
    run.send("run",{ids:["lint"]})
    run.job("check","lint").resolve(1)
    // @ts-expect-error the simulation still knows the item result type
    run.job("check","lint").resolve("bad")
    f.actor(booking,{tasks:{room:async()=>"ok","room.release":release}})
    import { billing,workspace } from "../lib/contracts.js"
    import {search as city} from "../lib/city.js"
    import {useUpload,usePlayer} from "../lib/adapter-contracts.js"
    const visitCity=city.next.search({city:"Paris"})
    const place:string=visitCity.next["lookup.done"]({place:"Paris"}).data.place
    const liveCity=actor(city)
    if(liveCity.view.state==="ready"){
      liveCity.view.data.place.trim()
      // @ts-expect-error the requested city is not in the service's response
      liveCity.view.data.city
    }
    // @ts-expect-error a task result must supply the destination
    visitCity.next["lookup.done"]({city:"Paris"})
    actor(city,{tasks:{lookup:async city=>({place:city.trim()})}})
    // @ts-expect-error a city is required
    city.next.search()
    const upload=useUpload("retry")
    if(upload.is("uploading")){
      upload.send.cancel()
      upload.children.dialog?.send.close?.()
      // @ts-expect-error only failed uploads can retry
      upload.send.retry()
    }
    if(upload.accepts("cancel"))upload.data.file.trim()
    // @ts-expect-error omitted arms
    upload.match({idle:()=>0})
    const player=usePlayer()
    if(player.accepts("seek"))player.send.pause()
    const file=workspace.next.resume().next.close().history?.open
    if(file?.state==="open.draft")file.data.text.trim()
    const shelf=actor(workspace,{tasks:{sync:async()=>{}}})
    shelf.view.send.edit?.({text:"hello"})
    // @ts-expect-error parent outcomes are private
    shelf.attempt("sync.done")
    // @ts-expect-error a nested input still needs text
    shelf.view.send.edit?.()
    const entry = billing.next.open({ raw: "25" })
    if (entry.status === "refused") {
      const invalid: "ready" = entry.reason.state
      throw Error(entry.reason.issues[0]?.message)
    }
    const charge: number = entry.data.cents
    const receipt: "ready" = entry.state
    // @ts-expect-error a schema transform preserves the input contract across declaration emit
    billing.next.open({ cents: 25 })
    // @ts-expect-error the raw form field never enters the state
    entry.data.raw
    import { paymentMachine } from "../lib/payment.js"
    const visit = simulate(paymentMachine)
    visit.job("pay").resolve("challenged")
    // @ts-expect-error a simulated task requires the declared result
    visit.job("pay").resolve("typo")
    import { drafts } from "../lib/auto-save.js"
    import { actor,machine,on,data,simulate,child,group,position,waitFor,type TasksOf } from "@understudy-build/fsm"
    import { useEditors, useDocument } from "../lib/adapter-contracts.js"
    import { editor as editorModel, openEditor, pages } from "../lib/editor.js"
    import { openCheckout } from "../lib/checkout.js"
    import {socket} from "../lib/socket.js"
    import {store} from "../lib/socket-store.js"
    const session = simulate(socket)
    session.children.reader?.send("finish",{bytes:3})
    // @ts-expect-error a joined child's action keeps its payload across declaration emit
    session.children.writer?.send("finish",{bytes:"3"})
    const savedSocket = store.restore("")
    if(savedSocket.status==="ok"){
      actor(socket,{restore:savedSocket.value})
      position(socket,{restore:savedSocket.value})
    }
    // @ts-expect-error a codec only captures its own model
    store.save(openCheckout())
    const order = openCheckout()
    const approved: Promise<{data:{amount:number}}> = waitFor(order.children.approval!, "approved")
    // @ts-expect-error a child cannot wait for a parent state
    waitFor(order.children.approval!, "paid")
    order.children.approval?.view.send.approve?.({amount:42})
    // @ts-expect-error a child approval needs a number across declaration emit
    order.children.approval?.view.send.approve?.({amount:"42"})
    // @ts-expect-error even downstream callers cannot send the private reply
    order.attempt("approval.done.approved",{amount:42})
    const layout = machine("writing", { open: group(pages, { draft: child(drafts) }) })
    const { children } = useDocument()
    children.draft?.send.edit({draft:"downstream"})
    // @ts-expect-error a child view cannot finish a task
    children.draft?.send["save.done"]()
    // @ts-expect-error consumers only see the declared names
    children.missing
    // @ts-expect-error a parent needs the draft service even across declaration emit
    actor(editorModel)
    const screen = openEditor(async () => {})
    const editor = useEditors(screen.children.draft!)[0]!
    const parent = actor(layout, {children:{draft:{tasks:{save:async()=>{}}}}})
    const shared = parent.children.draft
    if (shared) useEditors(shared)
    shared?.view.send.edit({draft:"hi"})
    // @ts-expect-error a child imported from another package still hides task outcomes
    shared?.attempt("save.done")
    parent.stop()
    if (editorModel.groups.open.matches(screen.get())) screen.view.send.close?.()
    editor.send.edit({ draft: "hi" })
    // @ts-expect-error a second consumer still cannot forge the completion of a save
    editor.send["save.done"]()
    // @ts-expect-error retry is available only after failure
    editor.send.retry()
    const bank = paymentMachine.next.pay({ invoice: "I" })
    if (bank.status !== "accepted") throw Error()
    const challenge = bank.next["pay.done"]("challenged")
    if (challenge.status !== "accepted") throw Error()
    const exact: "confirming" = challenge.state
    const service:TasksOf<typeof paymentMachine>["pay"] = async invoice => invoice.trim() ? "paid":"challenged"
    // @ts-expect-error a second consumer still needs an invoice
    paymentMachine.next.pay()
    const editing=drafts.next.edit({draft:"A"})
    if (editing.status !== "accepted") throw Error()
    const edited:string=editing.data.draft
    const saving=editing.next["debounce.after"]()
    if (saving.status !== "accepted") throw Error()
    const changed = saving.next.edit({draft:"B"})
    if (changed.status !== "accepted") throw Error()
    const queued:string | undefined=changed.data.queued
    // @ts-expect-error a queued edit needs the same text as the initial edit
    saving.next.edit({draft:42})
    const failure = saving.next["save.fail"]("offline")
    if (failure.status !== "accepted") throw Error()
    // @ts-expect-error retry reads the draft from the failed state
    failure.next.retry({draft:"late"})
    import {createPicker} from "../lib/picker.js"
    import {contract,useEverything} from "../lib/generic-contracts.js"
    type Fruit={name:string}
    const fruit=createPicker(async (query:string):Promise<Fruit[]>=>[{name:query}])
    if(fruit.view.is("picked"))fruit.view.data.name.trim()
    if(fruit.view.is("open"))fruit.view.send.pick({name:"fig"})
    // @ts-expect-error the caller's type survives declaration emit
    if(fruit.view.is("open"))fruit.view.send.pick({nmae:"fig"})
    // @ts-expect-error a generic contract keeps the type of its task
    actor(contract<Fruit>(),{tasks:{load:async()=>({value:1})}})
    type Doc={id:string;text:string}
    const generic=useEverything(null! as Doc,async():Promise<Doc>=>({id:"1",text:""}),String)
    const doc:Doc=generic.m.next.open("1").next["load.done"]({id:"1",text:""}).data
    // @ts-expect-error a document needs its text
    generic.m.next.open("1").next["load.done"]({id:"1"})
    if(generic.app.view.is("ready"))generic.app.view.send.report("offline")
    // @ts-expect-error a reason is a string
    if(generic.app.view.is("ready"))generic.app.view.send.report(1)
    const row=data<{id:string}>
    const m=machine("idle",{idle:{start:"s0"},${rows.join(",")}})
    const next:"s1"=m.next.start({id:"a"}).next.run({id:"b"}).state
    import {
      explicitBareChild,
      explicitDataChild,
      explicitTask,
      explicitAuto,
      exportedNext,
      exportedStep,
      exportedDataStep,
      exportedJoin,
      exportedHistory,
      exportedHistoryStep,
      exportedTaskStep,
    } from "../lib/compatibility.js"
    const returned: "a" = exportedNext.back().next.go().state
    // @ts-expect-error recursive cursor stays typed across declaration emit
    exportedStep.next.back().next.go().next.missing()
    const startedId: number = exportedDataStep.data.id
    // @ts-expect-error data step cursor stays typed across declaration emit
    exportedDataStep.next.missing()
    const taskValue: number = exportedTaskStep.next["run.done"](42).data.value
    // @ts-expect-error task cursor enforces result type across declaration emit
    exportedTaskStep.next["run.done"]("bad")
    if (exportedHistoryStep.state === "open.draft") exportedHistoryStep.data.text.trim()
    void [
      explicitBareChild,
      explicitDataChild,
      explicitTask,
      explicitAuto,
      exportedJoin,
      exportedHistory,
      returned,
      startedId,
      taskValue,
      doc,
    ]
  `,
  )
  // A module that imports only the core must be able to name every type it exports.
  mkdirSync(join(dir, "core"))
  write(
    "core/tsconfig.json",
    read(join(dir, "tsconfig.json")).replace(/"include":\[.*?\]/, '"include":["*.ts"]'),
  )
  write("core/city.ts", read(join(installed, "examples/city.ts")))
  write("core/account.ts", read(join(installed, "examples/account.ts")))
  write(
    "core/index.ts",
    `
    import * as f from "@understudy-build/fsm"
    import { account } from "./account.js"
    import { search } from "./city.js"
    export { account, search }
    export const city = f.actor(search, { tasks: { lookup: async (city) => ({ place: city }) } })
    export const { view } = city
    export const cancel = f.after(1_000, "idle")
    export const lookup = f.task(f.data<string>, { done: "ready", fail: "idle" })
    export const sent = city.view.send.search?.({ city: "Paris" })
    export const opened = search.next.search({ city: "Paris" })
    export const draft = f.on(f.data<{ text: string }>, { edit: "draft" })
    export const save = f.to("saving", ({ text }: { text: string }) => text || f.refuse("empty"))
  `,
  )
  write(
    "core/borrow.ts",
    `
    import * as f from "@understudy-build/fsm"
    const link = f.resource("link", f.data<{ send(text: string): void }>)
    export const chat = f.machine("online", {
      online: {
        post: f.stay((_, text: string) => f.start({ write: text }, undefined)),
        write: f.resourceCall(link)((socket, {input}) => socket.send(input), {input: f.data<string>}),
        presence: f.watch({}),
      },
    })
    const sent: string[] = []
    export const app = f.actor(chat, {
      resources: { link: f.slot({send(text: string) { sent.push(text) }}) },
      watch: { presence: () => {} },
    })
    app.view.send.post("hello")
    if (sent.join() !== "hello") throw Error("Call did not reach the borrowed resource")
    app.stop()
    // @ts-expect-error post requires a string
    const invalidPost = () => chat.next.post(1)
    `,
  )
  mkdirSync(join(dir, "loose"))
  write(
    "loose/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        strictFunctionTypes: false,
        target: "ES2022",
        module: "NodeNext",
        noEmit: true,
        types: [],
      },
    }),
  )
  write(
    "loose/check.ts",
    `
    import type { ChildRef } from "@understudy-build/fsm"
    type A = { readonly state: "a" }
    type B = { readonly state: "b" }
    type Go = { readonly type: "go" }
    type Back = { readonly type: "back" }
    declare const narrowChild: ChildRef<A, Go | Back, {}, A, "r1">
    const widerChild: ChildRef<A | B, Go, {}, A | B, "r1" | "r2"> = narrowChild
    void widerChild
  `,
  )
  // Most projects leave exactOptionalPropertyTypes off, which lets undefined into optional properties.
  mkdirSync(join(dir, "optional"))
  write(
    "optional/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "NodeNext",
        noEmit: true,
        types: [],
      },
    }),
  )
  write("optional/data-contracts.ts", consumerSource("tests/data-contracts.ts"))
  write("optional/parallel-contracts.ts", consumerSource("tests/parallel-contracts.ts"))
  write("optional/overlay.ts", consumerSource("examples/overlay.ts"))
  write(
    "optional/tasks.ts",
    `
    import * as f from "@understudy-build/fsm"
    f.run(async () => 1, { done: "ready", fail: "idle", each: undefined, match: undefined })
    f.task(f.data<"yes" | "no">, { done: undefined, match: { yes: "ready", no: "idle" }, fail: "idle" })
  `,
  )
  mkdirSync(join(dir, "diagnostics"))
  write("diagnostics/tsconfig.json", read(join(dir, "downstream/tsconfig.json")))
  write(
    "diagnostics/wrong.ts",
    `
    import { machine, on, data, stay, task, to, child, parallel } from "@understudy-build/fsm"
    machine("idle",{idle:{pay:"pyaing"},paying:{}})
    machine<{state:{idle:void;paid:{amount:number}};event:{charge:void}}>()({
      initial:"idle", states:{idle:{charge:"paid"},paid:{}}
    })
    const query=data<{query:string}>
    machine("idle",{
      idle:{search:"loading"},
      loading:on(query,{
        search:stay((_,{query}:{query:string})=>({query})),
        lookup:task(data<string>, {done:to("ready",({query},hit)=>({query,hit})),fail:"idle"}),
      }),
      ready:data<{query:string;hit:string}>,
    })
    machine("idle",{idle:{go:"done"},done:{},never:{}})
    const door=machine("open",{open:{shut:"shut"},shut:{lift:"open"}})
    const crane=machine("up",{up:{lift:stay((_,by:number)=>{})}})
    const winch=machine("up",{up:{lift:stay((_,by:string)=>{})}})
    machine("on",{on:parallel({door,lamp:machine("lit",{lit:{dim:"shut"}})})})
    machine("on",{on:parallel({door,lamp:machine("lit",{lit:{dim:"dark"},dark:{},broken:{}})})})
    parallel({crane,winch})
    parallel({porch:machine("on",{on:{front:child(door)}})})
    parallel({door})({shut:stay()})
    machine("a",{a:parallel({door})({go:"b"}),b:parallel({door})})
    const article={title:"Field notes",secret:1}
    machine("idle",{idle:{open:"page"},page:data<{title:string}>}).next.open(article)
  `,
  )
  const setup = `
    import * as f from "@understudy-build/fsm"
    import { child, group, history, parallel, acquire, watch, emit, when } from "@understudy-build/fsm"
    import * as react from "@understudy-build/fsm/react"
    import * as vue from "@understudy-build/fsm/vue"
    import * as solid from "@understudy-build/fsm/solid"
    import * as svelte from "@understudy-build/fsm/svelte"
    const search = f.machine("idle", {
      idle: { search: "loading" },
      loading: f.on(f.data<string>, { cancel: "idle", lookup: f.task({ done: "ready", fail: "failed" }) }),
      ready: f.data<string>,
      failed: {},
    })
    const parent = f.machine("open", { open: { box: child(search) } })
    const both = f.machine("open", {
      open: { box: child(search), load: f.task({ done: "open", fail: "open" }) },
    })
    const open = <T,>() => f.machine("idle", {
      idle: { search: "loading" },
      loading: f.on(f.data<string>, { lookup: f.task(f.data<T>, { done: "ready", fail: "idle" }) }),
      ready: f.data<T>,
    })
    const load = async () => {}
    const count = async (city: string) => city.length
    type City = { name: string }
    const lookup = async (city: string) => city.trim()
    const overrides = { tasks: { lookup, lokup: lookup } }
    declare const untyped: any
    const watched = f.machine("open", { open: { feed: watch({}) } })
    const output = f.machine("open", { open: { save: f.stay(() => emit(undefined, "saved")) } })
    const bound = f.machine("idle", {
      idle: { find: "loading" },
      loading: {
        lookup: f.run(lookup, { done: "ready", fail: "idle" }),
        refresh: f.run(lookup, { done: "ready", fail: "idle" }),
      },
      ready: {},
    })
    declare const view: f.ViewOf<typeof search>
    declare const app: f.ActorOf<typeof search>
    declare const store: import("@understudy-build/fsm").Tree<typeof bound>
    const restored = store.restore("{}")
    const outcome = await view.send.search!("Paris").tasks.lookup
    // A mistyped event prints the type of send, so only its suggestion is checked.
    view.send.serach("x")
  `
  const lines = [...setup.split("\n"), ...Object.keys(mistakes)]
  mkdirSync(join(dir, "messages"))
  write("messages/wrong.ts", lines.join("\n"))
  write(
    "messages/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        skipLibCheck: true,
        noEmit: true,
        types: [],
      },
    }),
  )
  const snippets = []
  let components = 0
  for (const [doc, markdown] of guides(installed)) {
    for (const [, source, below] of markdown.matchAll(
      /```ts\n([\s\S]*?)```(?:\n+```text\n([\s\S]*?)```)?/g,
    )) {
      const name = "snippet" + snippets.length
      write(name + ".ts", mark(source))
      snippets.push({ name, doc, source, below })
    }
    // Typecheck the setup code of Vue and Svelte single-file components.
    for (const [, script] of markdown.matchAll(
      /```(?:vue|svelte)\n<script[^>]*>([\s\S]*?)<\/script>/g,
    )) {
      write("component" + components + ".ts", script)
      components++
    }
    for (const [, source] of markdown.matchAll(/```tsx\n([\s\S]*?)```/g)) {
      // A first line such as "// post-form.tsx" names a file that another example imports.
      const file = source.match(/^\/\/ (\S+\.tsx)\n/)?.[1]
      write(file ?? "component" + components + ".tsx", source)
      components++
    }
  }
  if (!snippets.length) throw Error("No TypeScript examples found in docs")
  for (const compiler of compilers) {
    const tsc = resolve("node_modules", compiler, "bin/tsc")
    // An app with strict alone gets the same types from the library and from its emitted declarations.
    const plain = ["--exactOptionalPropertyTypes", "false", "--noUncheckedIndexedAccess", "false"]
    run(process.execPath, [tsc, "--version"])
    const [, , , , , bad, wrong] = await Promise.all([
      runAsync(process.execPath, [tsc, "--project", "."]),
      runAsync(process.execPath, [tsc, "--project", "core"]),
      runAsync(process.execPath, [tsc, "--project", "loose"]),
      runAsync(process.execPath, [tsc, "--project", "optional"]),
      runAsync(process.execPath, [tsc, "--project", ".", "--noEmit", ...plain]),
      execAsync(process.execPath, [tsc, "--project", "diagnostics", "--pretty", "false"]),
      execAsync(process.execPath, [tsc, "--project", "messages", "--pretty", "false"]),
    ])
    const emitted = read(join(dir, "lib/compatibility.d.ts"))
    if (/\/\*elided\*\/|\bany\b/.test(emitted)) {
      throw Error("Unexpected elided/any in compatibility.d.ts:\n" + emitted)
    }
    if (
      bad.status === 0 ||
      !/Unknown destination.*pyaing.*at idle.pay/.test(bad.stdout) ||
      !bad.stdout.includes(
        "'paid' stores data that idle.charge does not have. Compute it with to('paid', (data, payload) => ...)",
      ) ||
      !bad.stdout.includes(
        "Declare input or key at loading.lookup. Its state can change while it runs",
      ) ||
      !/No event leads to .*never/.test(bad.stdout) ||
      !/Unknown field .*secret/.test(bad.stdout) ||
      // A state of another region is as unknown as a typo.
      !/Unknown destination.*shut.*at lit.dim/.test(bad.stdout) ||
      !/No event leads to .*broken/.test(bad.stdout) ||
      !/lift.* in .*crane\.up.* and in .*winch\.up.* must carry the same data/.test(bad.stdout) ||
      !/Region .*porch.* owns the child .*front.*\. Declare it on the state/.test(bad.stdout) ||
      !/Region .*door.* already handles .*shut/.test(bad.stdout) ||
      !/Region .*door.* shares its name with another child or region/.test(bad.stdout)
    ) {
      throw Error("Missing edge diagnostic: " + bad.stdout + bad.stderr)
    }
    const messages = wrong.stdout.split(/^(?=messages\/wrong\.ts\()/m)
    const reported = (code) => {
      const at = `messages/wrong.ts(${lines.indexOf(code) + 1},`
      return messages.filter((message) => message.startsWith(at))
    }
    for (const [code, expected] of Object.entries(mistakes)) {
      const errors = reported(code)
      const message = errors.join("")
      const facts = expected.only ? [expected.only] : expected
      if (
        !message ||
        (expected.only && errors.length > 1) ||
        internals.test(message) ||
        !facts.every((fact) => message.includes(fact))
      ) {
        throw Error(
          `Unclear error on ${compiler} for ${code}\n${message || wrong.stdout + wrong.stderr}`,
        )
      }
    }
    if (!wrong.stdout.includes("Did you mean 'search'?")) {
      throw Error("Missing event suggestion on " + compiler)
    }
    const [, , , , ...printedOutputs] = await Promise.all([
      runAsync(process.execPath, [tsc, "--project", "downstream"]),
      runAsync(process.execPath, [tsc, "--project", "downstream", ...plain]),
      runAsync(process.execPath, ["lib/consumer.js"]),
      runAsync(process.execPath, ["core/lib/borrow.js"]),
      ...snippets.map(({ name }) => runAsync(process.execPath, ["lib/" + name + ".js"])),
    ])
    console.log("Downstream declarations, 320-state workflow and targeted diagnostics passed")
    const wrongOutputs = snippets.flatMap(({ doc, source, below }, index) =>
      differences(source, { printed: printedOutputs[index], below }).map(
        (text) => doc + " " + text,
      ),
    )
    if (wrongOutputs.length) throw Error("Wrong output in docs\n" + wrongOutputs.join("\n"))
    console.log(
      "Declarations, negative cases and",
      snippets.length + components,
      "doc examples passed",
    )
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
