import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, onTestFinished, test } from "vitest"

import type { Draft, Edit, Graph, Response } from "../src/visual/graph.js"
import { workshop } from "./project.js"

type Workshop = Awaited<ReturnType<typeof workshop>>

function opened(answer: Response): Draft {
  if (answer.status !== "open") throw new Error(JSON.stringify(answer))
  return answer
}
/** Look at the edits, then save what was shown, as the inspector does. */
async function save(shop: Workshop, { graph, edits }: { graph: Graph; edits: readonly Edit[] }) {
  const draft = opened(await shop.ask({ graph, edits }))
  return opened(await shop.ask({ graph, edits, write: draft.version }))
}

describe.each(["typescript", "ts6", "ts5"])("with %s", (typescript) => {
  test("edits a real machine and leaves a file that compiles and means what the diagram shows", async () => {
    const shop = await workshop(["checkout.ts"], { typescript })
    const before = shop.read("checkout.ts")
    const graph = await shop.load("checkout.ts", "checkout")
    const draft = await save(shop, {
      graph,
      edits: [
        { kind: "rename state", state: "closed", name: "cancelled" },
        { kind: "add state", state: "archived", from: "cancelled", event: "archive" },
        { kind: "add event", from: "archived", event: "reopen", to: "review" },
        {
          kind: "retarget event",
          from: "review",
          event: "cancel",
          to: "cancelled",
          next: "archived",
        },
      ],
    })

    expect(draft).toMatchObject({ written: true, faults: [], file: "examples/checkout.ts" })
    expect(shop.read("checkout.ts")).toBe(
      before
        .replace('denied: "closed" }', 'denied: "cancelled" }')
        .replace('cancel: "closed"', 'cancel: "archived"')
        .replace(
          '  closed: { retry: "review" },\n',
          '  cancelled: { retry: "review", archive: "archived" },\n  archived: { reopen: "review" },\n',
        ),
    )
    expect(await shop.load("checkout.ts", "checkout")).toEqual(draft.graph)
  })

  test("removing a state that others target names each event that breaks, with the library's words", async () => {
    const shop = await workshop(["checkout.ts"], { typescript })
    const before = shop.read("checkout.ts")
    const graph = await shop.load("checkout.ts", "checkout")
    const draft = opened(
      await shop.ask({ graph, edits: [{ kind: "remove state", state: "closed" }] }),
    )

    expect(draft.faults).toEqual([
      expect.objectContaining({
        state: "review",
        event: "approval.done.denied",
        message: "Unknown destination 'closed' at review.approval",
      }),
      expect.objectContaining({
        state: "review",
        event: "cancel",
        message: "Unknown destination 'closed' at review.cancel",
      }),
    ])
    const lines = before.split("\n").filter((line) => !line.includes("  closed: {"))
    expect(draft.faults.map(({ line }) => lines[line - 1]!.trim())).toEqual([
      "approval: f.child(approval, {",
      'cancel: "closed",',
    ])
    expect(shop.read("checkout.ts")).toBe(before)
  })

  test("a fault in a state with data names the work that causes it", async () => {
    const upload = `import * as f from "../src/index.js"
export const upload = f.machine("idle", {
  idle: { pick: "sending" },
  sending: f.on(f.data<{ file: string }>, { send: "sent", slow: f.after(1000, "idle") }),
  sent: f.on(f.data<{ url: string }>, { reset: "idle" }),
})
`
    const shop = await workshop({ "upload.ts": upload }, { typescript })
    const graph = await shop.load("upload.ts", "upload")
    const faultsOf = async (next: string) => {
      const event = "slow.after"
      const edit = { kind: "retarget event", from: "sending", event, to: "idle", next } as const
      return opened(await shop.ask({ graph, edits: [edit] })).faults
    }

    expect(await faultsOf("sent")).toMatchObject([
      {
        state: "sending",
        event: "slow",
        message:
          "'sent' stores data that sending.slow does not have. Compute it with to('sent', (data) => ...)",
      },
    ])
  })

  test("a fault in a task names the result that does not fit, or the state that is gone", async () => {
    const lookup = `import * as f from "../src/index.js"
export const lookup = f.machine("idle", {
  idle: { find: "loading" },
  loading: f.on(f.data<{ city: string }>, {
    load: f.task(f.data<{ x: number }>, { input: "city", done: "found", fail: "idle" }),
  }),
  found: f.on(f.data<{ x: number }>, { read: f.to("shown", ({ x }) => ({ text: String(x) })) }),
  shown: f.on(f.data<{ text: string }>, { again: "idle" }),
})
`
    const shop = await workshop({ "lookup.ts": lookup }, { typescript })
    const graph = await shop.load("lookup.ts", "lookup")
    const faultsOf = async (edit: Edit) => opened(await shop.ask({ graph, edits: [edit] })).faults
    const load = { state: "loading", event: "load" }

    expect(
      await faultsOf({
        kind: "retarget event",
        from: "loading",
        event: "load.done",
        to: "found",
        next: "shown",
      }),
    ).toMatchObject([
      {
        ...load,
        message:
          "The result of loading.load does not fit what 'shown' stores. Return that data from the service, or compute it with to('shown', (data, result) => ...)",
      },
    ])
    expect(await faultsOf({ kind: "remove state", state: "found" })).toMatchObject([
      { ...load, message: "Unknown destination 'found' at loading.load" },
    ])
  })

  test("renames and retargets an inline result without changing its mapper", async () => {
    const source = `import * as f from "../src/index.js"
export const search = f.machine("idle", {
  idle: { search: "loading", restore: "ready" },
  loading: f.on(f.data<string>, {
    lookup: f.run(async query => ({ title: query.trim() }), {
      done: { to: "ready", map: (_, result) => result.title },
      fail: "idle",
    }),
  }),
  ready: {},
})
`
    const shop = await workshop({ "search.ts": source }, { typescript })
    const graph = await shop.load("search.ts", "search")
    const draft = await save(shop, {
      graph,
      edits: [
        { kind: "rename state", state: "ready", name: "shown" },
        {
          kind: "retarget event",
          from: "loading",
          event: "lookup.done",
          to: "shown",
          next: "loading",
        },
      ],
    })
    expect(draft.faults).toEqual([])
    expect(shop.read("search.ts")).toBe(
      source.replace('to: "ready"', 'to: "loading"').replaceAll("ready", "shown"),
    )
    expect(await shop.load("search.ts", "search")).toEqual(draft.graph)
  })

  test("adding a handler to a renamed state preserves its discard declaration", async () => {
    const source = `import * as f from "../src/index.js"

async function read() { return "ready" }
export const lookup = f.machine("loading", {
  loading: { load: f.run(read, { done: "ready", fail: "offline" }) },
  ready: f.discard,
  offline: {},
})
`
    const shop = await workshop({ "lookup.ts": source }, { typescript })
    const graph = await shop.load("lookup.ts", "lookup")
    const draft = await save(shop, {
      graph,
      edits: [
        { kind: "rename state", state: "ready", name: "shown" },
        { kind: "add event", from: "shown", event: "reload", to: "loading" },
      ],
    })
    expect(draft.faults).toEqual([])
    expect(shop.read("lookup.ts")).toBe(
      source
        .replace('done: "ready"', 'done: "shown"')
        .replace("ready: f.discard", 'shown: f.on(f.discard, { reload: "loading" })'),
    )
  })

  test("the first event wraps just that use of a data declaration", async () => {
    const source = `import * as f from "../src/index.js"
import * as v from "valibot"

const page = f.data<{ text: string }>
export const book = f.machine("index", {
  index: { open: "page", review: "preview", zoom: "size", count: "total" },
  page,
  preview: page,
  size: f.data<number>,
  total: f.schema(v.pipe(v.string(), v.transform(Number))),
})
`
    const shop = await workshop({ "book.ts": source }, { typescript })
    const graph = await shop.load("book.ts", "book")
    const draft = await save(shop, {
      graph,
      edits: [
        { kind: "add event", from: "page", event: "close", to: "index" },
        { kind: "add event", from: "size", event: "reset", to: "size" },
        { kind: "add event", from: "total", event: "clear", to: "index" },
        { kind: "add event", from: "total", event: "back", to: "page" },
      ],
    })
    expect(draft).toMatchObject({ written: true, faults: [] })
    expect(shop.read("book.ts")).toBe(
      source
        .replace("  page,", '  page: f.on(page, { close: "index" }),')
        .replace("size: f.data<number>", 'size: f.on(f.data<number>, { reset: f.to("size") })')
        .replace(
          "total: f.schema(v.pipe(v.string(), v.transform(Number)))",
          'total: f.on(f.schema(v.pipe(v.string(), v.transform(Number))), { clear: "index", back: "page" })',
        ),
    )
    expect(await shop.load("book.ts", "book")).toEqual(draft.graph)
  })

  test("adding an event uses only an `on` imported from the machine library", async () => {
    const source = `import { machine, data, on } from "../src/index.js"
export const lamp = machine("off", { off: { press: "lit" }, lit: data<number> })
`
    const other = source.replace("data, on", "data") + 'import { on } from "./switch.js"\n'
    const shop = await workshop(
      { "lamp.ts": other, "switch.ts": "export const on = true\n" },
      { typescript },
    )
    const graph = await shop.load("lamp.ts", "lamp")
    const edits: Edit[] = [{ kind: "add event", from: "lit", event: "stop", to: "off" }]
    const blocked = opened(await shop.ask({ graph, edits }))
    const why = "Import `on` alongside `machine` to add an event"
    expect(blocked.source.rows.lit?.closed).toBe(why)
    expect(blocked.refused?.why).toBe(why + ".")
    expect(blocked.diff).toBe("")

    shop.write("lamp.ts", source)
    expect(await save(shop, { graph, edits })).toMatchObject({ written: true, faults: [] })
    expect(shop.read("lamp.ts")).toBe(
      source.replace("data<number>", 'on(data<number>, { stop: "off" })'),
    )
  })

  test("edits files that no configuration lists", async () => {
    const lamp = (name: string) =>
      `import * as f from "../src/index.js"\nexport const ${name} = f.machine("off", { off: { ${name}: "on" }, on: {} })\n`
    const shop = await workshop(
      { "desk.ts": lamp("desk"), "floor.ts": lamp("floor") },
      { typescript, include: ["nowhere"] },
    )
    for (const name of ["desk", "floor"]) {
      const graph = await shop.load(name + ".ts", name)
      const edits: Edit[] = [
        { kind: "rename state", state: "on", name: "lit" },
        { kind: "add event", from: "lit", event: "press", to: "off" },
      ]
      expect(await save(shop, { graph, edits })).toMatchObject({ written: true, faults: [] })
      expect(shop.read(name + ".ts")).toBe(
        lamp(name).replace('"on"', '"lit"').replace("on: {}", 'lit: { press: "off" }'),
      )
      const broken = await shop.ask({
        graph,
        edits: [{ kind: "remove state", state: "on" }],
      })
      expect(broken.status).toBe("missing")
    }
  })
})

test.each(["ts6", "ts5"])("checks edits on a case-sensitive host with %s", async (typescript) => {
  const shop = await workshop(["checkout.ts"], { typescript, caseSensitive: true })
  const graph = await shop.load("checkout.ts", "checkout")
  const draft = await save(shop, {
    graph,
    edits: [{ kind: "rename state", state: "closed", name: "cancelled" }],
  })
  expect(draft).toMatchObject({ written: true, faults: [], file: "examples/checkout.ts" })
  expect(await shop.load("checkout.ts", "checkout")).toEqual(draft.graph)
})

const letter = `\ufeff// The desk.
import * as f from '../src/index.js'

const page = f.data<{ text: string }>

/* prettier-ignore */
export const desk = f.machine({ state: 'draft', data: { text: '' } }, {
    draft : f.on(page, {
        // Typing keeps the state.
        write: f.stay((_, text: string) => ({ text })), // no trim
        send:   f.to('sent',   (page) => ({ text:page.text   }) ),
        drop: 'binned' /* for good */ },
    ),
    // Where it waits.
    sent: f.on(page, { recall: f.to('draft', ({ text }) => ({ text })), drop: 'binned' }),

    binned: {}, // the end
})
`.replaceAll("\n", "\r\n")

test("an edit keeps every other byte: comments, spacing, quotes, line ends and the byte order mark", async () => {
  const shop = await workshop({ "desk.ts": letter })
  const graph = await shop.load("desk.ts", "desk")
  const draft = await save(shop, {
    graph,
    edits: [
      { kind: "rename state", state: "binned", name: "trash can" },
      { kind: "add event", from: "trash can", event: "restore-it", to: "draft" },
      { kind: "remove event", from: "sent", event: "drop" },
    ],
  })

  expect(draft.written).toBe(true)
  expect(readFileSync(join(shop.root, "examples/desk.ts"), "utf8")).toBe(
    letter
      .replace("drop: 'binned' /*", "drop: 'trash can' /*")
      .replace("({ text })), drop: 'binned' }", "({ text })) }")
      .replace("binned: {},", "'trash can': { 'restore-it': 'draft' },"),
  )
  // The new event carries the text that a draft needs.
  expect(draft.faults).toEqual([])
})

test("removing a state takes the comment above it, and nothing around it", async () => {
  const shop = await workshop({ "desk.ts": letter })
  const graph = await shop.load("desk.ts", "desk")
  await save(shop, { graph, edits: [{ kind: "remove state", state: "sent" }] })
  expect(shop.read("desk.ts")).toBe(
    letter.replace(/ {4}\/\/ Where it waits\.\r\n {4}sent: .*\r\n/, ""),
  )
})

const noted = `import * as f from "../src/index.js"

export const m = f.machine("a", {
  a: { go: "b", end: "d" }, /* The next
     * one waits. */
  /*
    Where it waits.
  */
  // It is short.
  b: { next: "c" },
  /*
    Kept: the work.
  */
  c: { next: "d" },

  /* Kept: the end. */

  d: {},
})
`

test("removing a state takes whole block comments, and leaves its neighbours", async () => {
  const shop = await workshop({ "m.ts": noted })
  const graph = await shop.load("m.ts", "m")
  const edits: Edit[] = [
    { kind: "remove event", from: "a", event: "go" },
    { kind: "remove state", state: "b" },
    { kind: "remove state", state: "d" },
  ]
  const draft = await save(shop, { graph, edits })

  expect(draft.graph.states).toEqual(["a", "c"])
  expect(shop.read("m.ts")).toBe(
    noted
      .replace('go: "b", ', "")
      .replace(/ {2}\/\*\n {4}Where[\s\S]*?"c" },\n/, "")
      .replace("  d: {},\n", ""),
  )
})

const shared = `import * as f from "../src/index.js"

const common = { stop: "idle" } as const
export const goals = { finish: "done" } as const
const step = (to: "done") => f.to(to)

export const model = f.machine("idle", {
  idle: { start: "busy", ...common },
  busy: { ...common, finish: goals.finish, skip: step("done"), count: f.stay() },
  done: {},
})
`

test("what the diagram cannot express is read only, with a reason and a line", async () => {
  const shop = await workshop({ "model.ts": shared })
  const text = shop.read("model.ts")
  const graph = await shop.load("model.ts", "model")
  const { source } = opened(await shop.ask({ graph, edits: [] }))
  const line = (part: string) => text.split("\n").findIndex((item) => item.includes(part)) + 1

  expect(source.rows["busy"]).toMatchObject({
    line: line("busy: {"),
    events: {
      finish: { pinned: { done: "The diagram cannot read `goals.finish`" } },
      skip: { pinned: { done: 'The diagram cannot read `step("done")`' } },
    },
  })
  const attempts: Edit[] = [
    { kind: "retarget event", from: "busy", event: "finish", to: "done", next: "idle" },
    { kind: "retarget event", from: "busy", event: "skip", to: "done", next: "idle" },
    { kind: "remove event", from: "busy", event: "stop" },
    { kind: "rename state", state: "done", name: "over" },
    { kind: "remove state", state: "idle" },
  ]
  for (const edit of attempts) {
    const draft = opened(await shop.ask({ graph, edits: [edit] }))
    expect(draft.refused?.why ?? "made", JSON.stringify(edit)).toMatch(/\w+ .+\.$/)
    expect(draft).toMatchObject({ diff: "", written: false, graph })
    const kept = opened(await shop.ask({ graph, edits: [edit], write: draft.version }))
    expect(kept.written).toBe(false)
  }
  expect(shop.read("model.ts")).toBe(text)
})

test("a file that changed after the review is not overwritten", async () => {
  const shop = await workshop(["checkout.ts"])
  const graph = await shop.load("checkout.ts", "checkout")
  const edits: Edit[] = [{ kind: "add event", from: "paid", event: "refund", to: "closed" }]
  const { version } = opened(await shop.ask({ graph, edits }))
  const mine = shop.read("checkout.ts") + "// written by hand\n"
  shop.write("checkout.ts", mine)

  const late = opened(await shop.ask({ graph, edits, write: version }))
  expect(late.written).toBe(false)
  expect(shop.read("checkout.ts")).toBe(mine)

  expect(opened(await shop.ask({ graph, edits, write: late.version })).written).toBe(true)
  expect(shop.read("checkout.ts")).toContain("// written by hand")
})

test("a change on disk during the type check is not overwritten", async () => {
  let meanwhile = () => {}
  const shop = await workshop(["checkout.ts"], { onCheck: () => meanwhile() })
  const graph = await shop.load("checkout.ts", "checkout")
  const edits: Edit[] = [{ kind: "add event", from: "paid", event: "refund", to: "closed" }]
  const { version } = opened(await shop.ask({ graph, edits }))
  const mine = shop.read("checkout.ts") + "// written by hand\n"
  meanwhile = () => shop.write("checkout.ts", mine)

  const late = opened(await shop.ask({ graph, edits, write: version }))
  expect(late.written).toBe(false)
  expect(shop.read("checkout.ts")).toBe(mine)

  // The answer already shows the edit on top of the change, so it can be saved as it is.
  meanwhile = () => {}
  expect(opened(await shop.ask({ graph, edits, write: late.version })).written).toBe(true)
  expect(shop.read("checkout.ts")).toContain("// written by hand")
  expect(shop.read("checkout.ts")).toContain("refund")
})

test("a save replaces the file at once and keeps its permissions", async () => {
  const shop = await workshop(["checkout.ts"])
  const file = join(shop.root, "examples/checkout.ts")
  const graph = await shop.load("checkout.ts", "checkout")
  const edits: Edit[] = [{ kind: "add event", from: "paid", event: "refund", to: "closed" }]
  chmodSync(file, 0o640)
  await save(shop, { graph, edits })

  expect(statSync(file).mode & 0o777).toBe(0o640)
  expect(readdirSync(join(shop.root, "examples"))).toEqual(["checkout.ts"])
})

test("a file in another encoding is left alone", async () => {
  const shop = await workshop({
    "m.ts":
      'import * as f from "../src/index.js"\nexport const m = f.machine("a", { a: { go: "b" }, b: {} })\n',
  })
  const graph = await shop.load("m.ts", "m")
  const file = join(shop.root, "examples/m.ts")
  const latin = Buffer.concat([readFileSync(file), Buffer.from("// caf\xe9\n", "latin1")])
  writeFileSync(file, latin)

  expect(
    await shop.ask({ graph, edits: [{ kind: "rename state", state: "b", name: "c" }] }),
  ).toEqual({
    status: "failed",
    why: "examples/m.ts is not UTF-8 text, and saving it would damage it. Convert the file first.",
  })
  expect(readFileSync(file).equals(latin)).toBe(true)
})

test("machines that look the same are told apart by the developer", async () => {
  const lamp = (name: string) =>
    `export const ${name} = f.machine("off", { off: { press: "on" }, on: { press: "off" } })\n`
  const shop = await workshop({
    "lamps.ts": `import * as f from "../src/index.js"\n${lamp("desk")}${lamp("floor")}`,
  })
  const graph = await shop.load("lamps.ts", "floor")
  const answer = await shop.ask({ graph, edits: [] })
  expect(answer).toMatchObject({
    status: "several",
    choices: [{ name: "desk" }, { name: "floor" }],
  })
  const pick = answer.status === "several" ? answer.choices[1]!.id : ""
  expect(opened(await shop.ask({ graph, pick, edits: [] })).name).toBe("floor")
})

test("a file that a link brings in from outside the project is neither read nor written", async () => {
  const away = mkdtempSync(join(tmpdir(), "fsm-away-"))
  onTestFinished(() => rmSync(away, { recursive: true }))
  const secret =
    'import * as f from "../src/index.js"\nexport const m = f.machine("a", { a: { go: "b" }, b: {} })\n'
  writeFileSync(join(away, "away.ts"), secret)
  const shop = await workshop({ "home.ts": secret })
  const graph = await shop.load("home.ts", "m")
  rmSync(join(shop.root, "examples/home.ts"))
  symlinkSync(join(away, "away.ts"), join(shop.root, "examples/away.ts"))

  const answer = await shop.ask({ graph, edits: [{ kind: "rename state", state: "b", name: "c" }] })
  expect(answer.status).toBe("missing")
  expect(readFileSync(join(away, "away.ts"), "utf8")).toBe(secret)
  expect(existsSync(join(shop.root, "examples/home.ts"))).toBe(false)
})

describe("the listener", () => {
  test("answers only pages of this machine, and only what a page has to ask permission for", async () => {
    const shop = await workshop(["checkout.ts"])
    const graph = await shop.load("checkout.ts", "checkout")
    const body = JSON.stringify({ graph, edits: [] })
    expect((await shop.post(body)).status).toBe(200)
    expect((await shop.post(body, { origin: "https://example.com" })).status).toBe(403)
    expect((await shop.post(body, { origin: "http://localhost.example.com" })).status).toBe(403)
    expect((await shop.post(body, { origin: "null" })).status).toBe(403)
    expect((await shop.post(body, { "content-type": "text/plain" })).status).toBe(415)
    // A name that an attacker points at this machine arrives in the host header.
    const rebound = await new Promise<number | undefined>((resolve, reject) => {
      request(
        {
          port: shop.port,
          host: "127.0.0.1",
          method: "POST",
          headers: {
            host: "evil.test",
            origin: "http://localhost:5173",
            "content-type": "application/json",
          },
        },
        (reply) => resolve(reply.resume().statusCode),
      )
        .on("error", reject)
        .end(body)
    })
    expect(rebound).toBe(403)
  })

  test("refuses a request that is not one", async () => {
    const shop = await workshop(["checkout.ts"])
    expect(await shop.post("{")).toMatchObject({ status: 400 })
    expect(await shop.post('{"graph":1,"edits":[]}')).toMatchObject({
      status: 400,
      text: "request.graph is not an object.\n",
    })
  })
})
