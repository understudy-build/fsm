import { emit } from "../src/output.js"
import { record } from "./record.js"
import { expect, expectTypeOf, test } from "vitest"
import * as v from "valibot"
import * as f from "../src/index.js"
import * as persist from "../src/persist.js"
import { virtualClock } from "../src/verify.js"
import { socket } from "../examples/socket.js"
import { store } from "../examples/socket-store.js"

test("a restored join waits only for unfinished members and never reuses a saved visit", async () => {
  const app = f.actor(socket).start()
  app.children.reader!.attempt({ _tag: "finish", bytes: 3 })
  const old = app.children.writer!.at("open")!.finish
  const saved = await store.save(app)
  if (saved._tag !== "ok") throw Error(saved._tag)
  app.stop()
  const restore = await store.restore(saved.value)
  if (restore._tag !== "ok") throw Error(restore._tag)
  const next = f.actor(socket, { restore: restore.value }).start()
  expect(next.children.reader).toBeUndefined()
  expect(old({ bytes: 5 })).toEqual({ _tag: "stale" })
  next.children.writer!.attempt({ _tag: "finish", bytes: 4 })
  expect(next.get()).toEqual({
    _tag: "released",
    reader: { _tag: "closed", bytes: 3 },
    writer: { _tag: "closed", bytes: 4 },
  })
  next.stop()
  const retry = f.actor(socket, { restore: restore.value }).start()
  retry.attempt("cancel")
  retry.attempt("retry")
  expect(retry.children.reader?.get()).toEqual({ _tag: "open" })
  retry.stop()
})

const open = { state: { _tag: "open" }, children: {} }
const done = { state: { _tag: "closed", bytes: 1 }, children: {} }
test.each([
  { reader: open },
  { reader: open, writer: open, extra: open },
  { reader: done, writer: done },
  { reader: { ...done, children: { extra: open } }, writer: open },
  { reader: { state: { _tag: "closed", bytes: -1 }, children: {} }, writer: open },
])("rejects inconsistent or invalid stored members %#", async (children) => {
  const data = { version: 1, state: { state: { _tag: "connected" }, children } }
  const result = await store.restore(JSON.stringify(data))
  expect(result).toMatchObject({ _tag: "invalid" })
  if (result._tag === "invalid") expect(result.issues[0]?.path?.[0]).toBe("children")
})

const upload = f.machine("idle", {
  idle: { edit: "typing" },
  typing: f.state<{ text: string }>()({
    delay: f.after(
      5,
      f.to("saving", ({ text }) => ({ text })),
    ),
  }),
  saving: f.state<{ text: string }>()({ write: f.task({ done: "idle", fail: "idle" }) }),
})
const page = f.machine("open", { open: { upload: f.child(upload) } })
const root = f.machine("view", { view: { page: f.child(page) } })
const codec = persist.tree(root, {
  state: v.strictObject({ _tag: v.literal("view") }),
  children: {
    page: {
      state: v.strictObject({ _tag: v.literal("open") }),
      children: {
        upload: {
          state: v.variant("_tag", [
            v.strictObject({ _tag: v.literal("idle") }),
            v.strictObject({ _tag: v.literal("typing"), text: v.string() }),
            v.strictObject({ _tag: v.literal("saving"), text: v.string() }),
          ]),
        },
      },
    },
  },
})
test.each(["typing", "saving"])("a %s grandchild restarts work with restored fields", async (phase) => {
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
  const app = f.actor(root, { clock, children }).start()
  app.children.page!.children.upload!.attempt({ _tag: "edit", text: "saved" })
  clock.advance(phase === "typing" ? 3 : 5)
  const result = codec.save(app)
  app.stop()
  const saved = await result
  if (saved._tag !== "ok") throw Error(saved._tag)
  const restored = await codec.restore(saved.value)
  if (restored._tag !== "ok") throw Error(restored._tag)
  const next = f.actor(root, { restore: restored.value, clock, children }).start()
  expect(next.children.page?.children.upload?.get()).toEqual({ _tag: phase, text: "saved" })
  if (phase === "typing") {
    clock.advance(4)
    expect(writes).toHaveLength(0)
    clock.advance(1)
  } else expect(writes[0]!.signal.aborted).toBe(true)
  expect(writes.filter((w) => !w.signal.aborted).map((w) => w.text)).toEqual(["saved"])
  next.stop()
})

test("a completed child in a group remains absent across restore until the next visit", async () => {
  const choice = f.machine("asking", { asking: { finish: "done" }, done: {} })
  const group = f.group(
    { a: {}, b: { back: "a" } },
    {
      dialog: f.child(choice, { done: { done: "b" } }),
      leave: "closed",
    },
  )
  const model = f.machine("a", { ...group.states, closed: { open: "a" } })
  const codec = persist.tree(model, {
    state: v.strictObject({ _tag: v.picklist(["a", "b", "closed"]) }),
    children: { dialog: { state: v.strictObject({ _tag: v.picklist(["asking", "done"]) }) } },
  })
  const app = f.actor(model).start()
  app.children.dialog!.attempt("finish")
  expect(app.get()._tag).toBe("b")
  const saved = await codec.save(app)
  if (saved._tag !== "ok") throw Error(saved._tag)
  app.stop()
  const result = await codec.restore(saved.value)
  if (result._tag !== "ok") throw Error(result._tag)
  const next = f.actor(model, { restore: result.value }).start()
  next.attempt("back")
  expect(next.children.dialog).toBeUndefined()
  next.attempt("leave")
  next.attempt("open")
  expect(next.children.dialog?.get()._tag).toBe("asking")
  next.stop()
})

const side = f.machine("open", { open: { finish: "closed", delay: f.after(1, "closed") }, closed: {} })
const pair = f.join({ reader: [side, "closed"], writer: [side, "closed"] }, "released")
const group = f.group({ connected: {}, released: { back: "connected" } }, { io: pair, leave: "away" })
const grouped = f.machine("connected", { ...group.states, away: { retry: "connected" } })
const sideSchema = { state: v.strictObject({ _tag: v.picklist(["open", "closed"]) }) }
const schemas = {
  state: v.strictObject({ _tag: v.picklist(["connected", "released", "away"]) }),
  children: { reader: sideSchema, writer: sideSchema },
}
const groupedStore = persist.tree(grouped, schemas)

test.each(["reader", "writer"] as const)(
  "seeds a saved %s before synchronous sibling completion",
  async (name) => {
    const app = f.actor(grouped, { clock: virtualClock() }).start()
    app.children[name]!.attempt("finish")
    const saved = await groupedStore.save(app)
    app.stop()
    if (saved._tag !== "ok") throw Error(saved._tag)
    const restored = await groupedStore.restore(saved.value)
    if (restored._tag !== "ok") throw Error(restored._tag)
    const next = f
      .actor(grouped, {
        restore: restored.value,
        clock: {
          schedule(_, fire) {
            fire()
            return () => {}
          },
        },
      })
      .start()
    expect(next.get()._tag).toBe("released")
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
    const group = f.group(
      {
        open: {
          old: f.child(leaf),
          go: f.when(() => move, path === "inside" ? "preview" : "away"),
        },
        preview: { current: f.child(leaf) },
      },
      { shared: f.child(leaf) },
    )
    const model = f.machine("open", {
      ...group.states,
      away: { back: f.when(() => true, "preview") },
    })
    const schema = { state: v.strictObject({ _tag: v.picklist(["fresh", "changed"]) }) }
    const codec = persist.tree(model, {
      state: v.strictObject({ _tag: v.picklist(["open", "preview", "away"]) }),
      children: { old: schema, shared: schema, current: schema },
    })
    const app = f.actor(model).start()
    app.children.shared!.attempt("change")
    const saved = await codec.save(app)
    if (saved._tag !== "ok") throw Error(saved._tag)
    app.stop()
    move = true
    const restore = await codec.restore(saved.value)
    if (restore._tag !== "ok") throw Error(restore._tag)
    const next = f.actor(model, { restore: restore.value }).start()
    expect(next.get()._tag).toBe("preview")
    expect(next.children.old).toBeUndefined()
    expect(next.children.current?.get()._tag).toBe("fresh")
    expect(next.children.shared?.get()._tag).toBe(path === "inside" ? "changed" : "fresh")
    expect(await codec.save(next)).toMatchObject({ _tag: "ok" })
    next.stop()
  },
)

test("a group keeps partial and final results through a pause and restore, and drops them on exit while paused", async () => {
  const clock = virtualClock()
  const steps: string[] = []
  const app = f.actor(
    record(grouped, ({ event }) => steps.push(event._tag)),
    { clock },
  )
  const subscribe = () => app.subscribe(() => {})
  const pause = subscribe()
  const old = app.children.writer!.at("open")!.finish
  app.children.reader!.attempt("finish")
  pause()
  expect(clock.pending).toBe(0)
  const again = subscribe()
  expect(old()).toEqual({ _tag: "stale" })
  expect(app.children.reader).toBeUndefined()
  app.children.writer!.attempt("finish")
  again()
  const last = subscribe()
  expect(app.children.reader).toBeUndefined()
  expect(app.children.writer).toBeUndefined()
  expect(steps).toEqual(["io.done"])
  const saved = await groupedStore.save(app)
  if (saved._tag !== "ok") throw Error(saved._tag)
  last()
  app.attempt("leave")
  app.attempt("retry")
  app.start()
  expect(app.children.reader?.get()._tag).toBe("open")
  app.stop()
  const restored = await groupedStore.restore(saved.value)
  if (restored._tag !== "ok") throw Error(restored._tag)
  const next = f.actor(grouped, { clock, restore: restored.value }).start()
  next.attempt("back")
  expect(next.children.reader).toBeUndefined()
  expect(next.children.writer).toBeUndefined()
  expect(clock.pending).toBe(0)
  next.stop()
})

test("a parent refusal preserves the child exit and output across advance, pause and restore", async () => {
  const form = f.machine("draft", {
    draft: {
      send: f.to("sent", () => emit({}, { _tag: "delivered" })),
      cancel: f.to("sent", () => f.refuse("busy")),
    },
    sent: {},
  })
  const panel = f.machine("open", {
    open: { form: f.child(form, { done: { sent: f.to("closed", () => f.refuse("denied")) } }) },
    closed: {},
  })
  const before = f.position(panel)
  if (!before.hasChild("form")) throw Error("missing form")
  expect(
    before.advance("form", (c) => {
      if (!c.is("draft")) throw Error("expected draft")
      return c.next.cancel()
    }),
  ).toEqual({ _tag: "refused", reason: "busy" })
  const step = before.advance("form", (c) => {
    if (!c.is("draft")) throw Error("expected draft")
    return c.next.send()
  })
  expectTypeOf(step._tag).toEqualTypeOf<"accepted">()
  expectTypeOf(step.refusals).toEqualTypeOf<readonly "denied"[]>()
  expect(step).toMatchObject({
    _tag: "accepted",
    kind: "stay",
    state: { _tag: "open" },
    outputs: [{ _tag: "delivered" }],
    refusals: ["denied"],
  })
  expect(step.position.hasChild("form")).toBe(false)
  expect(before.hasChild("form")).toBe(true)

  const codec = persist.tree(panel, {
    state: v.strictObject({ _tag: v.picklist(["open", "closed"]) }),
    children: { form: { state: v.strictObject({ _tag: v.picklist(["draft", "sent"]) }) } },
  })
  const outputs: unknown[] = []
  const replies: unknown[] = []
  const options = {
    children: { form: { onOutput: (item: unknown) => outputs.push(item) } },
  }
  const app = f.actor(
    record(panel, ({ step }) => replies.push(step)),
    { ...options },
  )
  const pause = app.subscribe(() => {})
  app.children.form!.at("draft")!.send()
  expect(app.get()).toEqual(step.state)
  expect(outputs).toEqual(step.outputs)
  expect(replies).toEqual([{ _tag: "refused", reason: "denied" }])
  pause()
  app.start()
  expect(app.children.form).toBeUndefined()
  const saved = await codec.save(app)
  if (saved._tag !== "ok") throw Error(JSON.stringify(saved))
  app.stop()
  const restored = await codec.restore(saved.value)
  if (restored._tag !== "ok") throw Error(restored._tag)
  const resumed = f.actor(panel, { ...options, restore: restored.value }).start()
  expect(resumed.children.form).toBeUndefined()
  expect(await codec.save(resumed)).toEqual(saved)
  expect(outputs).toEqual(step.outputs)
  resumed.stop()
  resumed.start()
  expect(resumed.children.form?.get()).toEqual({ _tag: "draft" })
  resumed.stop()
})

test("refused keyed startup completions close each member once", async () => {
  const instant = f.machine("done", { done: {} })
  const model = f.machine("initial", {
    initial: { start: "busy" },
    busy: {
      items: f.child(instant).each(() => ["a", "b"], {
        done: { done: f.to("closed", (_, { id }) => f.refuse(id)) },
      }),
    },
    closed: {},
  })
  const step = f.position(model).next.start()
  expect(step.refusals).toEqual(["a", "b"])
  const codec = persist.tree(model, {
    state: v.strictObject({ _tag: v.picklist(["initial", "busy", "closed"]) }),
    children: { items: { state: v.strictObject({ _tag: v.literal("done") }) } },
  })
  const app = f.actor(model).start()
  app.attempt("start")
  const saved = await codec.save(app)
  if (saved._tag !== "ok") throw Error(JSON.stringify(saved))
  app.stop()
  const restored = await codec.restore(saved.value)
  if (restored._tag !== "ok") throw Error(restored._tag)
  const replies: unknown[] = []
  const resumed = f
    .actor(
      record(model, (event) => replies.push(event)),
      { restore: restored.value },
    )
    .start()
  expect(replies).toEqual([])
  expect(await codec.save(resumed)).toEqual(saved)
  resumed.stop()
})

test("a thrown completion cannot be saved as a finished member, even inside a group", async () => {
  const failure = new Error("declined")
  const states = f.group(
    {
      connected: {},
      released: {},
    },
    {
      reader: f.child(side, {
        done: {
          closed: f.to("released", () => {
            throw failure
          }),
        },
      }),
      leave: "away",
    },
  )
  const flow = f.machine("connected", { ...states.states, away: { retry: "connected" } })
  const codec = persist.tree(flow, { state: schemas.state, children: { reader: sideSchema } })
  const errors: unknown[] = []
  const app = f.actor(flow, { clock: virtualClock(), onError: (cause) => errors.push(cause) }).start()
  app.children.reader!.attempt("finish")
  expect(errors).toEqual([failure])
  expect(app.get()._tag).toBe("connected")
  expect(await codec.save(app)).toMatchObject({
    _tag: "invalid",
    issues: [{ message: "Parent did not accept child completion", path: ["children", "reader"] }],
  })
  app.attempt("leave")
  app.attempt("retry")
  expect((await codec.save(app))._tag).toBe("ok")
  app.stop()
})

test("tree checks missing, extra and malformed descendant schemas at construction", () => {
  const panel = f.machine("hidden", {
    hidden: { show: "shown" },
    shown: { socket: f.child(socket) },
  })
  const state = v.strictObject({ _tag: v.picklist(["shown", "hidden"]) })
  const closed = v.strictObject({ _tag: v.literal("closed"), bytes: v.number() })
  const sideValid = { state: v.variant("_tag", [v.strictObject({ _tag: v.literal("open") }), closed]) }
  const socketState = v.variant("_tag", [
    v.strictObject({ _tag: v.literal("connected") }),
    v.strictObject({ _tag: v.literal("released"), reader: closed, writer: closed }),
    v.strictObject({ _tag: v.literal("cancelled") }),
  ])
  const extra = {
    state: socketState,
    children: { reader: sideValid, writer: sideValid, typo: sideValid },
  }
  expect(() => persist.tree(panel, { state, children: { socket: extra } })).toThrow(
    'Unknown child schema "typo"',
  )
  const missing = { state: socketState, children: { reader: sideValid } }
  // @ts-expect-error writer has a trusted f.state row so omitting it is a compile error
  expect(() => persist.tree(panel, { state, children: { socket: missing } })).toThrow(
    'Missing state schema "closed"',
  )
  const malformed = { state: socketState, children: { reader: sideValid, writer: { state: {} } } }
  // @ts-expect-error the child state schema must implement Standard Schema v1
  expect(() => persist.tree(panel, { state, children: { socket: malformed } })).toThrow(
    "Expected Standard Schema v1",
  )
})

test("tree distinguishes a throwing child validator from missing children after stop", async () => {
  const cause = new Error("schema failed")
  const broken = persist.tree(grouped, {
    ...schemas,
    children: {
      ...schemas.children,
      writer: {
        state: {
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
  const app = f.actor(grouped, { clock: virtualClock() }).start()
  expect(await broken.save(app)).toEqual({ _tag: "schemaError", cause })
  app.stop()
  expect(await groupedStore.save(app)).toMatchObject({
    _tag: "invalid",
    issues: [{ message: "Missing child", path: ["children", "reader"] }],
  })
})

test("tree checks migrated children against the current schemas and join membership", async () => {
  const codec = persist.tree(grouped, {
    ...schemas,
    version: 2,
    migrate: {
      1: v.pipe(
        v.string(),
        v.transform((phase) => ({
          state: { _tag: "connected" },
          children: { reader: { state: { _tag: phase }, children: {} }, writer: open },
        })),
      ),
    },
  })
  const migrate = (state: string) => codec.restore(JSON.stringify({ version: 1, state }))
  expect(await migrate("bad")).toMatchObject({
    _tag: "invalid",
    issues: [{ path: ["children", "reader", "state", { key: "_tag" }] }],
  })
  const restored = await migrate("closed")
  if (restored._tag !== "ok") throw Error(restored._tag)
  const app = f.actor(grouped, { clock: virtualClock(), restore: restored.value }).start()
  expect(app.children.reader).toBeUndefined()
  app.children.writer!.attempt("finish")
  expect(app.get()._tag).toBe("released")
  app.stop()
})

test("pausing a restored parent keeps the latest child state, including edits since restore", async () => {
  const clock = virtualClock()
  const children = { page: { children: { upload: { tasks: { write: async () => {} } } } } }
  const app = f.actor(root, { clock, children }).start()
  const saved = await codec.save(app)
  app.stop()
  if (saved._tag !== "ok") throw Error(saved._tag)
  const restored = await codec.restore(saved.value)
  if (restored._tag !== "ok") throw Error(restored._tag)
  const next = f.actor(root, { clock, children, restore: restored.value })
  const pause = next.subscribe(() => {})
  const first = next.children.page!.children.upload!
  first.attempt({ _tag: "edit", text: "new" })
  pause()
  expect(clock.pending).toBe(0)
  next.start()
  expect(first.attempt({ _tag: "edit", text: "late" })).toEqual({ _tag: "stale" })
  expect(next.children.page?.children.upload?.get()).toEqual({ _tag: "typing", text: "new" })
  expect(clock.pending).toBe(1)
  next.stop()
})

test("tree persistence honors conditional when children and keyed children", async () => {
  const toggle = f.machine("off", { off: { flip: "on" }, on: { flip: "off" } })
  const panel = f.machine(
    { _tag: "open", show: false, tabs: ["a", "b"] as readonly string[] },
    {
      open: f.state<{ show: boolean; tabs: readonly string[] }>()({
        toggle: f.stay(({ show, tabs }) => ({ show: !show, tabs })),
        detail: f.child(toggle, { when: ({ show }) => show }),
        tabs: f.child(toggle).each("tabs"),
      }),
    },
  )
  const toggleSchema = { state: v.strictObject({ _tag: v.picklist(["off", "on"]) }) }
  const panelCodec = persist.tree(panel, {
    state: v.strictObject({
      _tag: v.literal("open"),
      show: v.boolean(),
      tabs: v.array(v.string()),
    }),
    children: { detail: toggleSchema, tabs: toggleSchema },
  })
  const app = f.actor(panel).start()
  app.children.tabs!.get("a")!.attempt("flip")
  const hiddenSaved = await panelCodec.save(app)
  if (hiddenSaved._tag !== "ok") throw Error(hiddenSaved._tag)
  expect(JSON.parse(hiddenSaved.value).state.children).toEqual({
    tabs: {
      "s:a": { state: { _tag: "on" }, children: {} },
      "s:b": { state: { _tag: "off" }, children: {} },
    },
  })
  app.attempt("toggle")
  app.children.detail!.attempt("flip")
  const shownSaved = await panelCodec.save(app)
  if (shownSaved._tag !== "ok") throw Error(shownSaved._tag)
  app.stop()

  const restored = await panelCodec.restore(shownSaved.value)
  if (restored._tag !== "ok") throw Error(restored._tag)
  const next = f.actor(panel, { restore: restored.value }).start()
  expect(next.children.detail?.get()).toEqual({ _tag: "on" })
  expect(next.children.tabs?.get("a")?.get()).toEqual({ _tag: "on" })
  expect(next.children.tabs?.get("b")?.get()).toEqual({ _tag: "off" })
  next.stop()

  // Reject inactive conditional child and missing keyed child
  const bogus = JSON.parse(hiddenSaved.value)
  bogus.state.children.detail = { state: { _tag: "off" }, children: {} }
  expect(await panelCodec.restore(JSON.stringify(bogus))).toMatchObject({
    _tag: "invalid",
    issues: [{ message: "Inactive child", path: ["children", "detail"] }],
  })
  const missingKey = JSON.parse(hiddenSaved.value)
  delete missingKey.state.children.tabs["s:b"]
  expect(await panelCodec.restore(JSON.stringify(missingKey))).toMatchObject({
    _tag: "invalid",
    issues: [{ message: "Missing child", path: ["children", "tabs", "s:b"] }],
  })
})

test("keyed tree persistence separates 1, '1', and 1n, allows empty families, and rejects impossible completions", async () => {
  const toggle = f.machine("off", { off: { flip: "on" }, on: { flip: "off" } })
  const mixed = f.machine(
    { _tag: "open", ids: [1, "1", 1n] as readonly (string | number | bigint)[] },
    {
      open: f.state<{ ids: readonly (string | number | bigint)[] }>()({
        set: f.stay((_, { ids }: { ids: readonly (string | number | bigint)[] }) => ({ ids })),
        items: f.child(toggle).each("ids", { done: { on: "done" } }),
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
    { _tag: "open", ids: [1, "1", 1n] as readonly (string | number | bigint)[] },
    {
      open: f.state<{ ids: readonly (string | number | bigint)[] }>()({
        set: f.stay((_, { ids }: { ids: readonly (string | number | bigint)[] }) => ({ ids })),
        items: f.child(counter).each("ids"),
      }),
    },
  )
  const live = f.actor(multi)
  const unsub = live.subscribe(() => {})
  live.children.items!.get(1)!.at("a")!.step()
  // Pause and resume must keep numeric 1 in "b" while "1" and 1n remain in "a".
  unsub()
  const unsub2 = live.subscribe(() => {})
  expect(live.children.items!.get(1)!.get()._tag).toBe("b")
  expect(live.children.items!.get("1")!.get()._tag).toBe("a")
  expect(live.children.items!.get(1n)!.get()._tag).toBe("a")
  unsub2()
  live.stop()

  // Save/restore with string + numeric keys (JSON-representable) preserves both distinctly, and empty family saves cleanly.
  const jsonKeys = f.machine(
    { _tag: "open", ids: [1, "1"] as readonly (string | number)[] },
    {
      open: f.state<{ ids: readonly (string | number)[] }>()({
        set: f.stay((_, { ids }: { ids: readonly (string | number)[] }) => ({ ids })),
        items: f.child(counter).each("ids"),
      }),
    },
  )
  const jsonCodec = persist.tree(jsonKeys, {
    state: v.strictObject({
      _tag: v.literal("open"),
      ids: v.array(v.union([v.string(), v.number()])),
    }),
    children: { items: { state: v.strictObject({ _tag: v.picklist(["a", "b"]) }) } },
  })
  const running = f.actor(jsonKeys).start()
  running.children.items!.get(1)!.at("a")!.step()
  const savedMixed = await jsonCodec.save(running)
  if (savedMixed._tag !== "ok") throw Error(savedMixed._tag)
  const restoredMixed = await jsonCodec.restore(savedMixed.value)
  if (restoredMixed._tag !== "ok") throw Error(restoredMixed._tag)
  const resumed = f.actor(jsonKeys, { restore: restoredMixed.value }).start()
  expect(resumed.children.items!.get(1)!.get()._tag).toBe("b")
  expect(resumed.children.items!.get("1")!.get()._tag).toBe("a")
  resumed.stop()

  // Empty keyed family saves and restores cleanly.
  running.at("open")!.set({ ids: [] })
  const savedEmpty = await jsonCodec.save(running)
  running.stop()
  if (savedEmpty._tag !== "ok") throw Error(savedEmpty._tag)
  const restoredEmpty = await jsonCodec.restore(savedEmpty.value)
  expect(restoredEmpty._tag).toBe("ok")

  // Forged completed keyed child whose completion exits the parent is rejected.
  const exitMachine = f.machine(
    { _tag: "open", ids: ["a"] as readonly string[] },
    {
      open: f.state<{ ids: readonly string[] }>()({
        items: f.child(toggle).each("ids", { done: { on: "done" } }),
      }),
      done: {},
    },
  )
  const exitCodec = persist.tree(exitMachine, {
    state: v.variant("_tag", [
      v.strictObject({ _tag: v.literal("open"), ids: v.array(v.string()) }),
      v.strictObject({ _tag: v.literal("done") }),
    ]),
    children: { items: { state: v.strictObject({ _tag: v.picklist(["off", "on"]) }) } },
  })
  const forged = JSON.stringify({
    version: 1,
    state: {
      state: { _tag: "open", ids: ["a"] },
      children: { items: { "s:a": { state: { _tag: "on" }, children: {} } } },
    },
  })
  expect(await exitCodec.restore(forged)).toMatchObject({
    _tag: "invalid",
    issues: [{ message: "Completion already left this visit", path: ["children", "items", "s:a"] }],
  })

  const fakeRefusal = JSON.parse(forged)
  fakeRefusal.state.children.items["s:a"].completion = "refused"
  expect(await exitCodec.restore(JSON.stringify(fakeRefusal))).toMatchObject({
    _tag: "invalid",
    issues: [{ path: ["children", "items", "s:a", "completion"] }],
  })

  // Multi-target done choice whose every branch leaves the owner also rejects forged completed snapshots.
  const multiExit = f.machine(
    { _tag: "open", ids: ["a"] as readonly string[] },
    {
      open: f.state<{ ids: readonly string[] }>()({
        items: f.child(toggle).each("ids", {
          done: {
            on: [f.to("doneA", (_, { id }) => (id === "a" ? {} : f.skip)), "doneB"],
          },
        }),
      }),
      doneA: {},
      doneB: {},
    },
  )
  const multiCodec = persist.tree(multiExit, {
    state: v.variant("_tag", [
      v.strictObject({ _tag: v.literal("open"), ids: v.array(v.string()) }),
      v.strictObject({ _tag: v.literal("doneA") }),
      v.strictObject({ _tag: v.literal("doneB") }),
    ]),
    children: { items: { state: v.strictObject({ _tag: v.picklist(["off", "on"]) }) } },
  })
  expect(await multiCodec.restore(forged)).toMatchObject({
    _tag: "invalid",
    issues: [{ message: "Completion already left this visit", path: ["children", "items", "s:a"] }],
  })

  // Invalid keys produced by a schema transform return invalid instead of throwing on restore.
  const badKeyCodec = persist.tree(jsonKeys, {
    state: v.variant("_tag", [
      v.strictObject({
        _tag: v.literal("open"),
        ids: v.pipe(
          v.array(v.union([v.string(), v.number()])),
          v.transform(() => [Number.NaN] as readonly (string | number)[]),
        ),
      }),
    ]),
    children: { items: { state: v.strictObject({ _tag: v.picklist(["a", "b"]) }) } },
  })
  const badKeyText = JSON.stringify({
    version: 1,
    state: { state: { _tag: "open", ids: ["x"] }, children: {} },
  })
  expect(badKeyCodec.restore(badKeyText)).toMatchObject({
    _tag: "invalid",
    issues: [{ path: ["children", "items"] }],
  })
})

test("model-driven persist.tree works with zero boilerplate and round-trips pure f.position", () => {
  // Dataless parent + dataless joined children need zero manual schemas.
  const autoCodec = persist.tree(grouped)
  const pos = f.position(grouped)
  if (!pos.hasChild("reader")) throw Error("expected reader")
  const half = pos.advance("reader", (reader) => {
    if (!reader.is("open")) throw Error("expected open")
    return reader.next.finish()
  })
  const saved = autoCodec.save(half.position)
  if (saved._tag !== "ok") throw Error(saved._tag)
  const restored = autoCodec.restore(saved.value)
  if (restored._tag !== "ok") throw Error(restored._tag)

  const resumed = f.position(grouped, { restore: restored.value })
  if (!resumed.is("connected")) throw Error("expected connected")
  expect(resumed.hasChild("reader")).toBe(false)
  if (!resumed.hasChild("writer")) throw Error("expected writer")
  const finished = resumed.advance("writer", (writer) => {
    if (!writer.is("open")) throw Error("expected open")
    return writer.next.finish()
  })
  expect(finished.position.state).toEqual({ _tag: "released" })

  // Undefined restore starts from initial position under exactOptionalPropertyTypes.
  expect(f.position(grouped, { restore: undefined }).state).toEqual({ _tag: "connected" })

  // Per-state schema overrides work on trees with f.state rows too.
  const closed = v.strictObject({ bytes: v.pipe(v.number(), v.minValue(0)) })
  const closedTagged = v.strictObject({
    _tag: v.literal("closed"),
    bytes: v.pipe(v.number(), v.minValue(0)),
  })
  const socketCodec = persist.tree(socket, {
    states: { released: v.strictObject({ reader: closedTagged, writer: closedTagged }) },
    children: {
      reader: { states: { closed } },
      writer: { states: { closed } },
    },
  })
  const sPos = f.position(socket)
  if (!sPos.hasChild("reader")) throw Error("expected reader")
  const sHalf = sPos.advance("reader", (reader) => {
    if (!reader.is("open")) throw Error("expected open")
    return reader.next.finish({ bytes: 7 })
  })
  const sSaved = socketCodec.save(sHalf.position)
  if (sSaved._tag !== "ok") throw Error(sSaved._tag)
  const sRestored = socketCodec.restore(sSaved.value)
  if (sRestored._tag !== "ok") throw Error(sRestored._tag)
  const sResumed = f.position(socket, { restore: sRestored.value })
  if (!sResumed.is("connected") || !sResumed.hasChild("writer")) throw Error("expected writer")
  const sDone = sResumed.advance("writer", (writer) => {
    if (!writer.is("open")) throw Error("expected open")
    return writer.next.finish({ bytes: 11 })
  })
  expect(sDone.position.state).toEqual({
    _tag: "released",
    reader: { _tag: "closed", bytes: 7 },
    writer: { _tag: "closed", bytes: 11 },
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

  const app = f.actor(grouped, { clock: virtualClock() }).start()
  const detach = kv.attach(app, "sock")

  app.children.reader!.attempt("finish")
  expect(errors).toEqual([])
  const mid = kv.load("sock")
  if (mid._tag !== "ok") throw Error(mid._tag)
  const midActor = f.actor(grouped, { clock: virtualClock(), restore: mid.value }).start()
  expect(midActor.children.reader).toBeUndefined()
  expect(midActor.children.writer?.get()).toEqual({ _tag: "open" })
  midActor.stop()

  app.children.writer!.attempt("finish")
  expect(errors).toEqual([])
  const done = kv.load("sock")
  if (done._tag !== "ok") throw Error(done._tag)
  expect(done.value.state).toEqual({ _tag: "released" })

  // Moving away and retrying re-mounts children and saves once both siblings settle.
  app.attempt("leave")
  app.attempt("retry")
  expect(errors).toEqual([])
  const retried = kv.load("sock")
  if (retried._tag !== "ok") throw Error(retried._tag)
  expect(retried.value.state).toEqual({ _tag: "connected" })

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
    open: { form: f.child(form, { done: { sent: f.to("closed", () => f.refuse("denied")) } }) },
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
  const livePanel = f.actor(panel).start()
  const binding = asyncKv.attach(livePanel, "panel")
  livePanel.children.form!.at("draft")!.send()
  await binding.flush()
  livePanel.stop()
  binding.stop()
  expect(asyncErrors).toEqual([])

  const loadedPanel = await asyncKv.load("panel")
  if (loadedPanel._tag !== "ok") throw Error(loadedPanel._tag)
  const resumedPanel = f.actor(panel, { restore: loadedPanel.value }).start()
  expect(resumedPanel.children.form).toBeUndefined()
  resumedPanel.stop()
})
