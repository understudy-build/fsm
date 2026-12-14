import { expect, test } from "vitest"
import * as v from "valibot"
import * as f from "../src/index.js"
import * as persist from "../src/persist.js"
import { virtualClock } from "../src/verify.js"
import { socket } from "../examples/socket.js"
import { store } from "../examples/socket-store.js"

test("a restored join waits only for unfinished members and never reuses a saved visit", async () => {
  const app = f.actor(socket).start()
  app.children.reader!.send({ _tag: "finish", bytes: 3 })
  const old = app.children.writer!.at("open")!.finish
  const saved = await store.save(app)
  if (saved._tag !== "ok") throw Error(saved._tag)
  app.stop()
  const restore = await store.restore(saved.value)
  if (restore._tag !== "ok") throw Error(restore._tag)
  const next = f.actor(socket, { restore: restore.value }).start()
  expect(next.children.reader).toBeUndefined()
  expect(old({ bytes: 5 })).toEqual({ _tag: "stale" })
  next.children.writer!.send({ _tag: "finish", bytes: 4 })
  expect(next.get()).toEqual({
    _tag: "released",
    reader: { _tag: "closed", bytes: 3 },
    writer: { _tag: "closed", bytes: 4 },
  })
  next.stop()
  const retry = f.actor(socket, { restore: restore.value }).start()
  retry.send("cancel")
  retry.send("retry")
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
  typing: f.state(({ text }: { text: string }) => ({ text }))({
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
  app.children.page!.children.upload!.send({ _tag: "edit", text: "saved" })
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
  app.children.dialog!.send("finish")
  expect(app.get()._tag).toBe("b")
  const saved = await codec.save(app)
  if (saved._tag !== "ok") throw Error(saved._tag)
  app.stop()
  const result = await codec.restore(saved.value)
  if (result._tag !== "ok") throw Error(result._tag)
  const next = f.actor(model, { restore: result.value }).start()
  next.send("back")
  expect(next.children.dialog).toBeUndefined()
  next.send("leave")
  next.send("open")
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
    app.children[name]!.send("finish")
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

test("a group keeps partial and final results through a pause and restore, and drops them on exit while paused", async () => {
  const clock = virtualClock()
  const steps: string[] = []
  const app = f.actor(grouped, { clock, onStep: ({ event }) => steps.push(event._tag) })
  const subscribe = () => app.subscribe(() => {})
  const pause = subscribe()
  const old = app.children.writer!.at("open")!.finish
  app.children.reader!.send("finish")
  pause()
  expect(clock.pending).toBe(0)
  const again = subscribe()
  expect(old()).toEqual({ _tag: "stale" })
  expect(app.children.reader).toBeUndefined()
  app.children.writer!.send("finish")
  again()
  const last = subscribe()
  expect(app.children.reader).toBeUndefined()
  expect(app.children.writer).toBeUndefined()
  expect(steps).toEqual(["io.done"])
  const saved = await groupedStore.save(app)
  if (saved._tag !== "ok") throw Error(saved._tag)
  last()
  app.send("leave")
  app.send("retry")
  app.start()
  expect(app.children.reader?.get()._tag).toBe("open")
  app.stop()
  const restored = await groupedStore.restore(saved.value)
  if (restored._tag !== "ok") throw Error(restored._tag)
  const next = f.actor(grouped, { clock, restore: restored.value }).start()
  next.send("back")
  expect(next.children.reader).toBeUndefined()
  expect(next.children.writer).toBeUndefined()
  expect(clock.pending).toBe(0)
  next.stop()
})

test("a rejected completion cannot be saved as a finished member, even inside a group", async () => {
  const failure = new Error("declined")
  const states = f.group(
    {
      connected: {},
      released: f.state((): {} => {
        throw failure
      })({}),
    },
    { reader: f.child(side, { done: { closed: "released" } }), leave: "away" },
  )
  const flow = f.machine("connected", { ...states.states, away: { retry: "connected" } })
  const codec = persist.tree(flow, { state: schemas.state, children: { reader: sideSchema } })
  const errors: unknown[] = []
  const app = f.actor(flow, { clock: virtualClock(), onError: (cause) => errors.push(cause) }).start()
  app.children.reader!.send("finish")
  expect(errors).toEqual([failure])
  expect(app.get()._tag).toBe("connected")
  expect(await codec.save(app)).toMatchObject({
    _tag: "invalid",
    issues: [{ message: "Parent did not accept child completion", path: ["children", "reader"] }],
  })
  app.send("leave")
  app.send("retry")
  expect((await codec.save(app))._tag).toBe("ok")
  app.stop()
})

test("tree checks missing, extra and malformed descendant schemas at construction", () => {
  const panel = f.machine("hidden", {
    hidden: { show: "shown" },
    shown: { socket: f.child(grouped) },
  })
  const state = v.strictObject({ _tag: v.picklist(["shown", "hidden"]) })
  const extra = { ...schemas, children: { ...schemas.children, typo: sideSchema } }
  expect(() => persist.tree(panel, { state, children: { socket: extra } })).toThrow(
    'Unknown child schema "typo"',
  )
  const missing = { ...schemas, children: { reader: sideSchema } }
  // @ts-expect-error a JavaScript caller omitted the writer
  expect(() => persist.tree(panel, { state, children: { socket: missing } })).toThrow(
    'Missing child schema "writer"',
  )
  const malformed = { ...schemas, children: { reader: sideSchema, writer: {} } }
  // @ts-expect-error the child needs a state schema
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
  app.children.writer!.send("finish")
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
  first.send({ _tag: "edit", text: "new" })
  pause()
  expect(clock.pending).toBe(0)
  next.start()
  expect(first.send({ _tag: "edit", text: "late" })).toEqual({ _tag: "stale" })
  expect(next.children.page?.children.upload?.get()).toEqual({ _tag: "typing", text: "new" })
  expect(clock.pending).toBe(1)
  next.stop()
})
