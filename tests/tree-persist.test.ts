import * as v from "valibot"
import { expect, expectTypeOf, test } from "vitest"

import { store } from "../examples/socket-store.js"
import { socket } from "../examples/socket.js"
import { child, group, join, position } from "../src/compose.js"
import * as f from "../src/index.js"
import * as persist from "../src/persist.js"
import { virtualClock } from "../src/verify.js"
import { emit, waitFor, when } from "../src/workflow.js"
import { at } from "./record.js"
import { record } from "./record.js"

test("a restored join waits only for unfinished members and never reuses a saved visit", async () => {
  const app = f.actor(socket)
  app.children.reader!.attempt("finish", { bytes: 3 })
  const old = app.children.writer!.view.send.finish!
  const saved = await store.save(app)
  if (saved.status !== "ok") throw Error(saved.status)
  app.stop()
  const restore = await store.restore(saved.value)
  if (restore.status !== "ok") throw Error(restore.status)
  const next = f.actor(socket, { restore: restore.value })
  expect(next.children.reader).toBeUndefined()
  expect(old({ bytes: 5 })).toEqual({ status: "stale" })
  next.children.writer!.attempt("finish", { bytes: 4 })
  expect(next.get()).toEqual({
    state: "released",
    data: {
      reader: { bytes: 3 },
      writer: { bytes: 4 },
    },
  })
  next.stop()
  const retry = f.actor(socket, { restore: restore.value })
  retry.attempt("cancel")
  retry.attempt("retry")
  expect(retry.children.reader?.get()).toEqual({ state: "open" })
  retry.stop()
})

const open = { state: "open", children: {} }
const done = { state: "closed", data: { bytes: 1 }, children: {} }
test.each([
  { reader: open },
  { reader: open, writer: open, extra: open },
  { reader: done, writer: done },
  { reader: { ...done, children: { extra: open } }, writer: open },
  { reader: { ...done, data: { bytes: -1 } }, writer: open },
])("rejects inconsistent or invalid stored members %#", async (children) => {
  const saved = { version: 1, value: { state: "connected", children } }
  const result = await store.restore(JSON.stringify(saved))
  expect(result).toMatchObject({ status: "invalid" })
  if (result.status === "invalid") expect(result.issues[0]?.path?.[0]).toBe("children")
})

const upload = f.machine("idle", {
  idle: { edit: "typing" },
  typing: f.on(f.data<{ text: string }>, {
    delay: f.after(
      5,
      f.to("saving", ({ text }) => ({ text })),
    ),
  }),
  saving: f.on(f.data<{ text: string }>, { write: f.task({ done: "idle", fail: "idle" }) }),
})
const page = f.machine("open", { open: { upload: child(upload) } })
const root = f.machine("view", { view: { page: child(page) } })
const text = v.strictObject({ text: v.string() })
const codec = persist.tree(root, {
  children: { page: { children: { upload: { states: { typing: text, saving: text } } } } },
})
test.each(["typing", "saving"])(
  "a %s grandchild continues its work with restored fields",
  async (phase) => {
    const clock = virtualClock()
    const writes: { text: string; signal: AbortSignal }[] = []
    const children = {
      page: {
        children: {
          upload: {
            tasks: {
              write: ({ text }, { signal }) => {
                writes.push({ text, signal })
                return new Promise<void>(() => {})
              },
            },
          },
        },
      },
    } satisfies { page: { children: { upload: { tasks: f.TasksOf<typeof upload> } } } }
    const app = f.actor(root, { clock, children })
    app.children.page!.children.upload!.attempt("edit", { text: "saved" })
    clock.advance(phase === "typing" ? 3 : 5)
    const result = codec.save(app)
    app.stop()
    const saved = await result
    if (saved.status !== "ok") throw Error(saved.status)
    const restored = await codec.restore(saved.value)
    if (restored.status !== "ok") throw Error(restored.status)
    const next = f.actor(root, { restore: restored.value, clock, children })
    expect(next.children.page?.children.upload?.get()).toEqual({
      state: phase,
      data: { text: "saved" },
    })
    if (phase === "typing") {
      // Three of the five milliseconds passed before the save.
      clock.advance(1)
      expect(writes).toHaveLength(0)
      clock.advance(1)
    } else expect(writes[0]!.signal.aborted).toBe(true)
    expect(writes.filter((w) => !w.signal.aborted).map((w) => w.text)).toEqual(["saved"])
    next.stop()
  },
)

test("a completed child in a group remains absent across restore until the next visit", async () => {
  const choice = f.machine("asking", { asking: { finish: "done" }, done: {} })
  const model = f.machine("a", {
    open: group(
      { a: {}, b: { back: "a" } },
      {
        dialog: child(choice, { done: { done: "b" } }),
        leave: "closed",
      },
    ),
    closed: { open: "a" },
  })
  const codec = persist.tree(model)
  const app = f.actor(model)
  app.children.dialog!.attempt("finish")
  expect(app.get().state).toBe("b")
  const saved = await codec.save(app)
  if (saved.status !== "ok") throw Error(saved.status)
  app.stop()
  const result = await codec.restore(saved.value)
  if (result.status !== "ok") throw Error(result.status)
  const next = f.actor(model, { restore: result.value })
  next.attempt("back")
  expect(next.children.dialog).toBeUndefined()
  next.attempt("leave")
  next.attempt("open")
  expect(next.children.dialog?.get().state).toBe("asking")
  next.stop()
})

const side = f.machine("open", {
  open: { finish: "closed", delay: f.after(1, "closed") },
  closed: {},
})
const pair = join({ reader: [side, "closed"], writer: [side, "closed"] }, "released")
const grouped = f.machine("connected", {
  linked: group(
    { connected: {}, released: f.on(f.discard, { back: "connected" }) },
    { io: pair, leave: "away" },
  ),
  away: { retry: "connected" },
})
const groupedStore = persist.tree(grouped)

test.each(["reader", "writer"] as const)(
  "seeds a saved %s before synchronous sibling completion",
  async (name) => {
    const app = f.actor(grouped, { clock: virtualClock() })
    app.children[name]!.attempt("finish")
    const saved = await groupedStore.save(app)
    app.stop()
    if (saved.status !== "ok") throw Error(saved.status)
    const restored = await groupedStore.restore(saved.value)
    if (restored.status !== "ok") throw Error(restored.status)
    const next = f.actor(grouped, {
      restore: restored.value,
      clock: {
        schedule(_, fire) {
          fire()
          return () => {}
        },
      },
    })
    expect(next.get().state).toBe("released")
    expect(next.children.reader).toBeUndefined()
    expect(next.children.writer).toBeUndefined()
    next.stop()
  },
)

test.each(["inside", "outside"] as const)(
  "restore selects the settled row and keeps only owners visited throughout an %s path",
  async (path) => {
    let move = false
    const leaf = f.machine("fresh", { fresh: { change: "changed" }, changed: {} })
    const model = f.machine("open", {
      pages: group(
        {
          open: {
            old: child(leaf),
            go: when(() => move, path === "inside" ? "preview" : "away"),
          },
          preview: { current: child(leaf) },
        },
        { shared: child(leaf) },
      ),
      away: { back: when(() => true, "preview") },
    })
    const codec = persist.tree(model)
    const app = f.actor(model)
    app.children.shared!.attempt("change")
    const saved = await codec.save(app)
    if (saved.status !== "ok") throw Error(saved.status)
    app.stop()
    move = true
    const restore = await codec.restore(saved.value)
    if (restore.status !== "ok") throw Error(restore.status)
    const next = f.actor(model, { restore: restore.value })
    expect(next.get().state).toBe("preview")
    expect(next.children.old).toBeUndefined()
    expect(next.children.current?.get().state).toBe("fresh")
    expect(next.children.shared?.get().state).toBe(path === "inside" ? "changed" : "fresh")
    expect(await codec.save(next)).toMatchObject({ status: "ok" })
    next.stop()
  },
)

test("a group keeps partial and final results through a pause and restore, and drops them on exit while paused", async () => {
  const clock = virtualClock()
  const steps: string[] = []
  const app = f.actor(
    record(grouped, ({ event }) => steps.push(event.type)),
    { clock, run: "observed" },
  )
  const subscribe = () => app.subscribe(() => {})
  const pause = subscribe()
  const writer = app.children.writer
  app.children.reader!.attempt("finish")
  pause()
  expect(clock.pending).toBe(0)
  const again = subscribe()
  expect(app.children.writer).toBe(writer)
  expect(app.children.reader).toBeUndefined()
  app.children.writer!.attempt("finish")
  again()
  const last = subscribe()
  expect(app.children.reader).toBeUndefined()
  expect(app.children.writer).toBeUndefined()
  expect(steps).toEqual(["io.done"])
  const saved = await groupedStore.save(app)
  if (saved.status !== "ok") throw Error(saved.status)
  last()
  app.attempt("leave")
  app.attempt("retry")
  app.subscribe(() => {})
  expect(app.children.reader?.get().state).toBe("open")
  app.stop()
  const restored = await groupedStore.restore(saved.value)
  if (restored.status !== "ok") throw Error(restored.status)
  const next = f.actor(grouped, { clock, restore: restored.value })
  next.attempt("back")
  expect(next.children.reader).toBeUndefined()
  expect(next.children.writer).toBeUndefined()
  expect(clock.pending).toBe(0)
  next.stop()
})

test("a parent refusal preserves the child exit and output across advance, pause and restore", async () => {
  const form = f.machine("draft", {
    draft: {
      send: f.to("sent", () => emit(undefined, { type: "delivered" })),
      cancel: f.to("sent", () => f.refuse("busy")),
    },
    sent: {},
  })
  const panel = f.machine("open", {
    open: { form: child(form, { done: { sent: f.to("closed", () => f.refuse("denied")) } }) },
    closed: {},
  })
  const before = position(panel)
  if (!before.hasChild("form")) throw Error("missing form")
  expect(
    before.advance("form", (c) => {
      if (!c.is("draft")) throw Error("expected draft")
      return c.next.cancel()
    }),
  ).toEqual({ status: "refused", reason: "busy" })
  const step = before.advance("form", (c) => {
    if (!c.is("draft")) throw Error("expected draft")
    return c.next.send()
  })
  expectTypeOf(step.status).toEqualTypeOf<"accepted">()
  expectTypeOf(step.refusals).toEqualTypeOf<readonly "denied"[]>()
  expect(step).toMatchObject({
    status: "accepted",
    kind: "stay",
    state: "open",
    outputs: [{ type: "delivered" }],
    refusals: ["denied"],
  })
  expect(step.position.hasChild("form")).toBe(false)
  expect(before.hasChild("form")).toBe(true)

  const codec = persist.tree(panel)
  const outputs: unknown[] = []
  const replies: unknown[] = []
  const options = {
    children: { form: { onOutput: (item: unknown) => outputs.push(item) } },
  }
  const app = f.actor(
    record(panel, ({ step }) => replies.push(step)),
    { ...options, run: "observed" },
  )
  const pause = app.subscribe(() => {})
  app.children.form!.view.send.send!()
  expect(app.get()).toEqual(at(step))
  expect(outputs).toEqual(step.outputs)
  expect(replies).toEqual([{ status: "refused", reason: "denied" }])
  pause()
  app.subscribe(() => {})
  expect(app.children.form).toBeUndefined()
  const saved = await codec.save(app)
  if (saved.status !== "ok") throw Error(JSON.stringify(saved))
  app.stop()
  const restored = await codec.restore(saved.value)
  if (restored.status !== "ok") throw Error(restored.status)
  const resumed = f.actor(panel, { ...options, restore: restored.value })
  expect(resumed.children.form).toBeUndefined()
  expect(await codec.save(resumed)).toEqual(saved)
  expect(outputs).toEqual(step.outputs)
  resumed.stop()
})

test("refused keyed startup completions close each member once", async () => {
  const instant = f.machine("done", { done: {} })
  const model = f.machine("initial", {
    initial: { start: "busy" },
    busy: {
      items: child(instant).each(() => ["a", "b"], {
        done: { done: f.to("closed", (_, { id }) => f.refuse(id)) },
      }),
    },
    closed: {},
  })
  const step = position(model).next.start()
  expect(step.refusals).toEqual(["a", "b"])
  const codec = persist.tree(model)
  const app = f.actor(model)
  app.attempt("start")
  const saved = await codec.save(app)
  if (saved.status !== "ok") throw Error(JSON.stringify(saved))
  app.stop()
  const restored = await codec.restore(saved.value)
  if (restored.status !== "ok") throw Error(restored.status)
  const replies: unknown[] = []
  const resumed = f.actor(
    record(model, (event) => replies.push(event)),
    { restore: restored.value },
  )
  expect(replies).toEqual([])
  expect(await codec.save(resumed)).toEqual(saved)
  resumed.stop()
})

test("a thrown completion cannot be saved as a finished member, even inside a group", async () => {
  const failure = new Error("declined")
  const flow = f.machine("connected", {
    linked: group(
      {
        connected: {},
        released: {},
      },
      {
        reader: child(side, {
          done: {
            closed: f.to("released", () => {
              throw failure
            }),
          },
        }),
        leave: "away",
      },
    ),
    away: { retry: "connected" },
  })
  const codec = persist.tree(flow)
  const errors: unknown[] = []
  const app = f.actor(flow, { clock: virtualClock(), onError: (cause) => errors.push(cause) })
  app.children.reader!.attempt("finish")
  expect(errors).toEqual([failure])
  expect(app.get().state).toBe("connected")
  expect(await codec.save(app)).toMatchObject({
    status: "invalid",
    issues: [{ message: "Parent did not accept child completion", path: ["children", "reader"] }],
  })
  app.attempt("leave")
  app.attempt("retry")
  expect((await codec.save(app)).status).toBe("ok")
  app.stop()
})

test("a persister reports each commit that a failed child keeps from being saved, then recovers", () => {
  const leaf = f.machine("open", { open: { finish: "closed" }, closed: {} })
  const flow = f.machine(
    { state: "on", data: 0 },
    {
      on: f.on(f.schema(v.number()), {
        leaf: child(leaf, {
          done: {
            closed: f.to("off", () => {
              throw new Error("mapper")
            }),
          },
        }),
        count: f.stay((n) => n + 1),
        leave: f.to("off", () => {}),
      }),
      off: { back: f.to("on", () => 0) },
    },
  )
  const entries = new Map<string, string>()
  const failures: unknown[] = []
  const kv = persist.persister(
    {
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => void entries.set(key, value),
      removeItem: (key) => void entries.delete(key),
    },
    persist.tree(flow),
    { onError: (failure) => failures.push(failure) },
  )
  const lost = {
    status: "invalid",
    issues: [{ message: "Parent did not accept child completion", path: ["children", "leaf"] }],
  }
  const app = f.actor(flow, { onError: () => {} })
  kv.attach(app, "flow")
  app.attempt("count")
  const before = entries.get("flow")
  expect(failures).toEqual([])

  app.children.leaf!.attempt("finish")
  expect(failures).toEqual([lost])
  app.attempt("count")
  expect(failures).toEqual([lost, lost])
  expect(entries.get("flow")).toBe(before)

  app.attempt("leave")
  app.attempt("back")
  expect(failures).toHaveLength(2)
  expect(kv.load("flow")).toMatchObject({
    status: "ok",
    value: { state: "on", data: 0, children: { leaf: { state: "open" } } },
  })
  app.stop()
})

test("a persister reports a child that could not start", () => {
  const leaf = f.machine("open", { open: {} })
  const flow = f.machine("off", { off: { enter: "on" }, on: { leaf: child(leaf) } })
  const failures: { status: string }[] = []
  const kv = persist.persister(
    { getItem: () => null, setItem() {}, removeItem() {} },
    persist.tree(flow),
    { onError: (failure) => failures.push(failure) },
  )
  const app = f.actor(flow, {
    onError() {},
    children: {
      leaf: {
        initial() {
          throw new Error("no draft")
        },
      },
    },
  })
  kv.attach(app, "flow")
  expect(failures).toEqual([])
  app.attempt("enter")
  expect(failures).toMatchObject([{ status: "invalid" }])
  app.stop()
})

test("tree checks missing, extra and malformed descendant schemas at construction", () => {
  const panel = f.machine("hidden", {
    hidden: { show: "shown" },
    shown: { socket: child(socket) },
  })
  const bytes = v.strictObject({ bytes: v.number() })
  const side = { states: { closed: bytes } }
  const states = { released: v.strictObject({ reader: bytes, writer: bytes }) }
  const extra = { states, children: { reader: side, writer: side, typo: side } }
  expect(() => persist.tree(panel, { children: { socket: extra } })).toThrow(
    'Unknown child schema "typo"',
  )
  const missing = { states, children: { reader: side } }
  // @ts-expect-error writer has a trusted f.data row so omitting it is a compile error
  expect(() => persist.tree(panel, { children: { socket: missing } })).toThrow(
    'Missing state schema "closed"',
  )
  const malformed = { states, children: { reader: side, writer: { snapshot: {} } } }
  // @ts-expect-error the child schema must implement Standard Schema v1
  expect(() => persist.tree(panel, { children: { socket: malformed } })).toThrow(
    "Expected Standard Schema v1",
  )
})

test("tree distinguishes a throwing child validator from missing children after stop", async () => {
  const cause = new Error("schema failed")
  const broken = persist.tree(grouped, {
    children: {
      writer: {
        snapshot: {
          "~standard": {
            version: 1,
            validate() {
              throw cause
            },
          },
        },
      },
    },
  })
  const app = f.actor(grouped, { clock: virtualClock() })
  expect(await broken.save(app)).toEqual({ status: "schemaError", cause })
  app.stop()
  expect(await groupedStore.save(app)).toMatchObject({
    status: "invalid",
    issues: [{ message: "Missing child", path: ["children", "reader"] }],
  })
})

test("tree checks migrated children against the current schemas and join membership", async () => {
  const codec = persist.tree(grouped, {
    version: 2,
    migrate: {
      1: v.pipe(
        v.string(),
        v.transform((phase) => ({
          state: "connected",
          children: { reader: { state: phase, children: {} }, writer: open },
        })),
      ),
    },
  })
  const migrate = (phase: string) => codec.restore(JSON.stringify({ version: 1, value: phase }))
  expect(await migrate("bad")).toMatchObject({
    status: "invalid",
    issues: [{ path: ["children", "reader", "state"] }],
  })
  const restored = await migrate("closed")
  if (restored.status !== "ok") throw Error(restored.status)
  const app = f.actor(grouped, { clock: virtualClock(), restore: restored.value })
  expect(app.children.reader).toBeUndefined()
  app.children.writer!.attempt("finish")
  expect(app.get().state).toBe("released")
  app.stop()
})

test("pausing a restored parent keeps the latest child state, including edits since restore", async () => {
  const clock = virtualClock()
  const children = { page: { children: { upload: { tasks: { write: async () => {} } } } } }
  const app = f.actor(root, { clock, children })
  const saved = await codec.save(app)
  app.stop()
  if (saved.status !== "ok") throw Error(saved.status)
  const restored = await codec.restore(saved.value)
  if (restored.status !== "ok") throw Error(restored.status)
  const next = f.actor(root, { clock, children, run: "observed", restore: restored.value })
  const pause = next.subscribe(() => {})
  const first = next.children.page!.children.upload!
  first.attempt("edit", { text: "new" })
  pause()
  expect(clock.pending).toBe(0)
  next.subscribe(() => {})
  expect(next.children.page?.children.upload).toBe(first)
  expect(next.children.page?.children.upload?.get()).toEqual({
    state: "typing",
    data: { text: "new" },
  })
  expect(clock.pending).toBe(1)
  next.stop()
})

test("a write that finishes in a paused child reaches the saved tree", async () => {
  const draft = f.machine("saving", {
    saving: { write: f.task({ onUnsubscribe: "finish", done: "saved", fail: "saving" }) },
    saved: {},
  })
  const page = f.machine("open", { open: { drafts: child(draft).each(() => ["a", "b"]) } })
  const entries = new Map<string, string>()
  const store = persist.persister(
    {
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => void entries.set(key, value),
    },
    persist.tree(page),
  )
  const reply = Promise.withResolvers<void>()
  const app = f.actor(page, {
    run: "observed",
    children: { drafts: { tasks: { write: () => reply.promise } } },
  })
  store.attach(app, "page")
  app.subscribe(() => {})()
  const reached = Promise.all(
    ["a", "b"].map((id) => waitFor(app.children.drafts!.get(id)!, "saved")),
  )
  reply.resolve()
  await reached
  app.stop()

  const loaded = store.load("page")
  if (loaded.status !== "ok") throw Error(loaded.status)
  const writes: string[] = []
  const next = f.actor(page, {
    restore: loaded.value,
    children: { drafts: { tasks: { write: async () => void writes.push("write") } } },
  })
  expect([...next.children.drafts!.values()].map((ref) => ref.get().state)).toEqual([
    "saved",
    "saved",
  ])
  expect(writes).toEqual([])
  next.stop()
})

test("tree persistence honors conditional when children and keyed children", async () => {
  const toggle = f.machine("off", { off: { flip: "on" }, on: { flip: "off" } })
  const panel = f.machine(
    { state: "open", data: { show: false, tabs: ["a", "b"] as readonly string[] } },
    {
      open: f.on(f.data<{ show: boolean; tabs: readonly string[] }>, {
        toggle: f.stay(({ show, tabs }) => ({ show: !show, tabs })),
        detail: child(toggle, { when: ({ show }) => show }),
        tabs: child(toggle).each("tabs"),
      }),
    },
  )
  const panelCodec = persist.tree(panel, {
    states: { open: v.strictObject({ show: v.boolean(), tabs: v.array(v.string()) }) },
  })
  const app = f.actor(panel)
  app.children.tabs!.get("a")!.attempt("flip")
  const hiddenSaved = await panelCodec.save(app)
  if (hiddenSaved.status !== "ok") throw Error(hiddenSaved.status)
  expect(JSON.parse(hiddenSaved.value).value.children).toEqual({
    tabs: {
      "s:a": { state: "on", children: {} },
      "s:b": { state: "off", children: {} },
    },
  })
  app.attempt("toggle")
  app.children.detail!.attempt("flip")
  const shownSaved = await panelCodec.save(app)
  if (shownSaved.status !== "ok") throw Error(shownSaved.status)
  app.stop()

  const restored = await panelCodec.restore(shownSaved.value)
  if (restored.status !== "ok") throw Error(restored.status)
  const next = f.actor(panel, { restore: restored.value })
  expect(next.children.detail?.get()).toEqual({ state: "on" })
  expect(next.children.tabs?.get("a")?.get()).toEqual({ state: "on" })
  expect(next.children.tabs?.get("b")?.get()).toEqual({ state: "off" })
  next.stop()

  // Reject inactive conditional child and missing keyed child
  const bogus = JSON.parse(hiddenSaved.value)
  bogus.value.children.detail = { state: "off", children: {} }
  expect(await panelCodec.restore(JSON.stringify(bogus))).toMatchObject({
    status: "invalid",
    issues: [{ message: "Inactive child", path: ["children", "detail"] }],
  })
  const missingKey = JSON.parse(hiddenSaved.value)
  delete missingKey.value.children.tabs["s:b"]
  expect(await panelCodec.restore(JSON.stringify(missingKey))).toMatchObject({
    status: "invalid",
    issues: [{ message: "Missing child", path: ["children", "tabs", "s:b"] }],
  })
})

test("keyed tree persistence separates 1, '1', and 1n, allows empty families, and rejects impossible completions", async () => {
  const toggle = f.machine("off", { off: { flip: "on" }, on: { flip: "off" } })
  const mixed = f.machine(
    { state: "open", data: { ids: [1, "1", 1n] as readonly (string | number | bigint)[] } },
    {
      open: f.on(f.data<{ ids: readonly (string | number | bigint)[] }>, {
        set: f.stay((_, { ids }: { ids: readonly (string | number | bigint)[] }) => ({ ids })),
        items: child(toggle).each("ids", { done: { on: "done" } }),
      }),
      done: {},
    },
  )
  const app = f.actor(mixed)
  const leave = app.subscribe(() => {})
  // Advance only numeric key 1? Actually on exits to done; test pause/resume with non-exiting machine first.
  leave()
  app.stop()

  const counter = f.machine("a", { a: { step: "b" }, b: { step: "a" } })
  const multi = f.machine(
    { state: "open", data: { ids: [1, "1", 1n] as readonly (string | number | bigint)[] } },
    {
      open: f.on(f.data<{ ids: readonly (string | number | bigint)[] }>, {
        set: f.stay((_, { ids }: { ids: readonly (string | number | bigint)[] }) => ({ ids })),
        items: child(counter).each("ids"),
      }),
    },
  )
  const live = f.actor(multi)
  const unsub = live.subscribe(() => {})
  live.children.items!.get(1)!.view.send.step!()
  // Pause and resume must keep numeric 1 in "b" while "1" and 1n remain in "a".
  unsub()
  const unsub2 = live.subscribe(() => {})
  expect(live.children.items!.get(1)!.get().state).toBe("b")
  expect(live.children.items!.get("1")!.get().state).toBe("a")
  expect(live.children.items!.get(1n)!.get().state).toBe("a")
  unsub2()
  live.stop()

  // Save/restore with string + numeric keys (JSON-representable) preserves both distinctly, and empty family saves cleanly.
  const jsonKeys = f.machine(
    { state: "open", data: { ids: [1, "1"] as readonly (string | number)[] } },
    {
      open: f.on(f.data<{ ids: readonly (string | number)[] }>, {
        set: f.stay((_, { ids }: { ids: readonly (string | number)[] }) => ({ ids })),
        items: child(counter).each("ids"),
      }),
    },
  )
  const jsonCodec = persist.tree(jsonKeys, {
    states: { open: v.strictObject({ ids: v.array(v.union([v.string(), v.number()])) }) },
  })
  const running = f.actor(jsonKeys)
  running.children.items!.get(1)!.view.send.step!()
  const savedMixed = await jsonCodec.save(running)
  if (savedMixed.status !== "ok") throw Error(savedMixed.status)
  const restoredMixed = await jsonCodec.restore(savedMixed.value)
  if (restoredMixed.status !== "ok") throw Error(restoredMixed.status)
  const resumed = f.actor(jsonKeys, { restore: restoredMixed.value })
  expect(resumed.children.items!.get(1)!.get().state).toBe("b")
  expect(resumed.children.items!.get("1")!.get().state).toBe("a")
  resumed.stop()

  // Empty keyed family saves and restores cleanly.
  running.view.send.set!({ ids: [] })
  const savedEmpty = await jsonCodec.save(running)
  running.stop()
  if (savedEmpty.status !== "ok") throw Error(savedEmpty.status)
  const restoredEmpty = await jsonCodec.restore(savedEmpty.value)
  expect(restoredEmpty.status).toBe("ok")

  // Forged completed keyed child whose completion exits the parent is rejected.
  const exitMachine = f.machine(
    { state: "open", data: { ids: ["a"] as readonly string[] } },
    {
      open: f.on(f.data<{ ids: readonly string[] }>, {
        items: child(toggle).each("ids", { done: { on: "done" } }),
      }),
      done: f.discard,
    },
  )
  const ids = v.strictObject({ ids: v.array(v.string()) })
  const exitCodec = persist.tree(exitMachine, { states: { open: ids } })
  const forged = JSON.stringify({
    version: 1,
    value: {
      state: "open",
      data: { ids: ["a"] },
      children: { items: { "s:a": { state: "on", children: {} } } },
    },
  })
  expect(await exitCodec.restore(forged)).toMatchObject({
    status: "invalid",
    issues: [{ message: "Completion already left this visit", path: ["children", "items", "s:a"] }],
  })

  const fakeRefusal = JSON.parse(forged)
  fakeRefusal.value.children.items["s:a"].completion = "refused"
  expect(await exitCodec.restore(JSON.stringify(fakeRefusal))).toMatchObject({
    status: "invalid",
    issues: [{ path: ["children", "items", "s:a", "completion"] }],
  })

  // Multi-target done choice whose every branch leaves the owner also rejects forged completed snapshots.
  const multiExit = f.machine(
    { state: "open", data: { ids: ["a"] as readonly string[] } },
    {
      open: f.on(f.data<{ ids: readonly string[] }>, {
        items: child(toggle).each("ids", {
          done: {
            on: [f.to("doneA", (_, { id }) => (id === "a" ? undefined : f.skip)), "doneB"],
          },
        }),
      }),
      doneA: {},
      doneB: f.discard,
    },
  )
  const multiCodec = persist.tree(multiExit, { states: { open: ids } })
  expect(await multiCodec.restore(forged)).toMatchObject({
    status: "invalid",
    issues: [{ message: "Completion already left this visit", path: ["children", "items", "s:a"] }],
  })

  // Invalid keys produced by a schema transform return invalid instead of throwing on restore.
  const badKeyCodec = persist.tree(jsonKeys, {
    snapshot: v.strictObject({
      state: v.literal("open"),
      data: v.strictObject({
        ids: v.pipe(
          v.array(v.union([v.string(), v.number()])),
          v.transform(() => [Number.NaN] as readonly (string | number)[]),
        ),
      }),
    }),
  })
  const badKeyText = JSON.stringify({
    version: 1,
    value: { state: "open", data: { ids: ["x"] }, children: {} },
  })
  expect(badKeyCodec.restore(badKeyText)).toMatchObject({
    status: "invalid",
    issues: [{ path: ["children", "items"] }],
  })
})

test("model-driven persist.tree works with zero boilerplate and round-trips pure f.position", () => {
  // Dataless parent + dataless joined children need zero manual schemas.
  const autoCodec = persist.tree(grouped)
  const pos = position(grouped)
  if (!pos.hasChild("reader")) throw Error("expected reader")
  const half = pos.advance("reader", (reader) => {
    if (!reader.is("open")) throw Error("expected open")
    return reader.next.finish()
  })
  const saved = autoCodec.save(half.position)
  if (saved.status !== "ok") throw Error(saved.status)
  const restored = autoCodec.restore(saved.value)
  if (restored.status !== "ok") throw Error(restored.status)

  const resumed = position(grouped, { restore: restored.value })
  if (!resumed.is("connected")) throw Error("expected connected")
  expect(resumed.hasChild("reader")).toBe(false)
  if (!resumed.hasChild("writer")) throw Error("expected writer")
  const finished = resumed.advance("writer", (writer) => {
    if (!writer.is("open")) throw Error("expected open")
    return writer.next.finish()
  })
  expect(at(finished.position)).toEqual({ state: "released" })

  // Undefined restore starts from initial position under exactOptionalPropertyTypes.
  expect(at(position(grouped, { restore: undefined }))).toEqual({ state: "connected" })

  // Per-state schema overrides work on trees with f.data rows too.
  const closed = v.strictObject({ bytes: v.pipe(v.number(), v.minValue(0)) })
  const closedTagged = v.strictObject({
    type: v.literal("closed"),
    bytes: v.pipe(v.number(), v.minValue(0)),
  })
  const socketCodec = persist.tree(socket, {
    states: { released: v.strictObject({ reader: closedTagged, writer: closedTagged }) },
    children: {
      reader: { states: { closed } },
      writer: { states: { closed } },
    },
  })
  const sPos = position(socket)
  if (!sPos.hasChild("reader")) throw Error("expected reader")
  const sHalf = sPos.advance("reader", (reader) => {
    if (!reader.is("open")) throw Error("expected open")
    return reader.next.finish({ bytes: 7 })
  })
  const sSaved = socketCodec.save(sHalf.position)
  if (sSaved.status !== "ok") throw Error(sSaved.status)
  const sRestored = socketCodec.restore(sSaved.value)
  if (sRestored.status !== "ok") throw Error(sRestored.status)
  const sResumed = position(socket, { restore: sRestored.value })
  if (!sResumed.is("connected") || !sResumed.hasChild("writer")) throw Error("expected writer")
  const sDone = sResumed.advance("writer", (writer) => {
    if (!writer.is("open")) throw Error("expected open")
    return writer.next.finish({ bytes: 11 })
  })
  expect(at(sDone.position)).toEqual({
    state: "released",
    data: {
      reader: { bytes: 7 },
      writer: { bytes: 11 },
    },
  })
})

test("persister and asyncPersister attach to tree actors on child commits, joins, refusals, and stop", async () => {
  const autoCodec = persist.tree(grouped)
  const data = new Map<string, string>()
  const errors: unknown[] = []
  const kv = persist.persister(
    {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => void data.set(key, value),
      removeItem: (key) => void data.delete(key),
    },
    autoCodec,
    { onError: (error) => errors.push(error) },
  )

  const app = f.actor(grouped, { clock: virtualClock() })
  const detach = kv.attach(app, "sock")

  app.children.reader!.attempt("finish")
  expect(errors).toEqual([])
  const mid = kv.load("sock")
  if (mid.status !== "ok") throw Error(mid.status)
  const midActor = f.actor(grouped, { clock: virtualClock(), restore: mid.value })
  expect(midActor.children.reader).toBeUndefined()
  expect(midActor.children.writer?.get()).toEqual({ state: "open" })
  midActor.stop()

  app.children.writer!.attempt("finish")
  expect(errors).toEqual([])
  const done = kv.load("sock")
  if (done.status !== "ok") throw Error(done.status)
  expect(at(done.value)).toEqual({ state: "released" })

  // Moving away and retrying re-mounts children and saves once both siblings settle.
  app.attempt("leave")
  app.attempt("retry")
  expect(errors).toEqual([])
  const retried = kv.load("sock")
  if (retried.status !== "ok") throw Error(retried.status)
  expect(at(retried.value)).toEqual({ state: "connected" })

  // Stopping does not overwrite storage with an invalid stopped snapshot.
  app.stop()
  expect(errors).toEqual([])
  detach()

  // Async persister works on trees too and persists parent refusals cleanly.
  const form = f.machine("draft", {
    draft: { send: "sent" },
    sent: {},
  })
  const panel = f.machine("open", {
    open: { form: child(form, { done: { sent: f.to("closed", () => f.refuse("denied")) } }) },
    closed: {},
  })
  const panelCodec = persist.tree(panel)
  const asyncData = new Map<string, string>()
  const asyncErrors: unknown[] = []
  const asyncKv = persist.asyncPersister(
    {
      getItem: async (key) => asyncData.get(key) ?? null,
      setItem: async (key, value) => void asyncData.set(key, value),
    },
    panelCodec,
    { onError: (error) => asyncErrors.push(error) },
  )
  const livePanel = f.actor(panel)
  const binding = asyncKv.attach(livePanel, "panel")
  livePanel.children.form!.view.send.send!()
  await binding.flush()
  livePanel.stop()
  binding.stop()
  expect(asyncErrors).toEqual([])

  const loadedPanel = await asyncKv.load("panel")
  if (loadedPanel.status !== "ok") throw Error(loadedPanel.status)
  const resumedPanel = f.actor(panel, { restore: loadedPanel.value })
  expect(resumedPanel.children.form).toBeUndefined()
  resumedPanel.stop()
})

/** Follow an actor with a persister over a map, and collect what it could not save. */
function follow(app: object, model: object) {
  const saved = new Map<string, string>()
  const errors: string[] = []
  const stop = persist
    .persister(
      {
        getItem: (key) => saved.get(key) ?? null,
        setItem: (key, value) => void saved.set(key, value),
      },
      persist.tree(model as typeof grouped),
      { onError: ({ status }) => errors.push(status) },
    )
    .attach(app as never, "app")
  return { errors, stop, last: () => JSON.parse(saved.get("app")!).value }
}
const leaf = f.machine("open", { open: { finish: "done" }, done: {} })

/** When the actor pauses, seen from the result of the child that its parent throws on. */
const pauses = ["never", "before", "in onError", "after"] as const
test.each(pauses.flatMap((pause) => [1, 2].map((depth) => ({ pause, depth }))))(
  "a result that a parent throws on is reported at depth $depth, when the actor pauses $pause",
  ({ pause, depth }) => {
    const page = f.machine("on", {
      on: {
        nudge: f.stay(),
        leaf: child(leaf, {
          done: {
            done: f.to("end", () => {
              throw new Error("bad result")
            }),
          },
        }),
      },
      end: {},
    })
    const top = f.machine("on", { on: { nudge: f.stay(), page: child(page) } })
    const model = depth === 1 ? page : top
    let leave = () => {}
    const root = f.actor(model as typeof top, {
      run: "observed",
      onError: () => pause === "in onError" && leave(),
    })
    leave = root.subscribe(() => {})
    const { errors, last, stop } = follow(root, model)
    root.attempt("nudge")
    const before = last()
    if (pause === "before") leave()
    const parent = depth === 1 ? (root as unknown as f.ActorOf<typeof page>) : root.children.page!
    parent.children.leaf!.attempt("finish")
    if (pause === "after") leave()
    expect(new Set(errors)).toEqual(new Set(["invalid"]))
    errors.length = 0
    root.attempt("nudge")
    expect(new Set(errors)).toEqual(new Set(["invalid"]))
    expect(last()).toEqual(before)
    stop()
    root.stop()
  },
)

test("a persister saves what a child of a child settles on, without another event", () => {
  const page = f.machine("on", {
    on: { leaf: child(leaf, { done: { done: f.to("off", () => f.refuse("no")) } }), leave: "off" },
    off: { back: "on" },
  })
  const model = f.machine("on", { on: { page: child(page) } })
  const app = f.actor(model)
  const { errors, last, stop } = follow(app, model)
  const inside = () => last().children.page
  app.children.page!.attempt("leave")
  expect(inside()).toEqual({ state: "off", children: {} })
  app.children.page!.attempt("back")
  expect(inside()).toEqual({ state: "on", children: { leaf: { state: "open", children: {} } } })
  app.children.page!.children.leaf!.attempt("finish")
  expect(inside()).toMatchObject({ children: { leaf: { state: "done", completion: "refused" } } })
  expect(errors).toEqual([])
  stop()
  app.stop()
})
