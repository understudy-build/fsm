import * as v from "valibot"
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from "vitest"
import { z } from "zod"

import { watch } from "../src/activities.js"
import { own } from "../src/binding.js"
import * as compose from "../src/compose.js"
import * as f from "../src/index.js"
import {
  asyncPersister,
  decode,
  persister,
  snapshot,
  type AsyncStorage,
  type Loaded,
  type PersistFailure,
  type Restored,
  type Saved,
  type SyncStorage,
} from "../src/persist.js"
import { emit } from "../src/workflow.js"
import { accepted, at } from "./record.js"

const Draft = z.strictObject({
  state: z.literal("editing"),
  data: z.strictObject({ text: z.string().min(1), revision: z.number().int().nonnegative() }),
})
type Draft = z.output<typeof Draft>
const State = z.discriminatedUnion("state", [z.strictObject({ state: z.literal("idle") }), Draft])
type State = z.output<typeof State>
const draft = (fields: Partial<Draft["data"]> = {}): Draft => ({
  state: "editing",
  data: { text: "Hello", revision: 1, ...fields },
})
const file = (value: unknown, version = 1) => JSON.stringify({ version, value })

function memorySyncStorage() {
  const map = new Map<string, string>()
  const storage: SyncStorage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  }
  return { map, storage }
}

it("moves a restored machine with a decoded event and writes only the next state", async () => {
  const light = f.machine({
    initial: "off",
    states: { off: { toggle: "on" }, on: { toggle: "off" } },
  })
  const Light = z.union([
    z.strictObject({ state: z.literal("off") }),
    z.strictObject({ state: z.literal("on") }),
  ])
  const codec = snapshot(Light, {
    version: 2,
    migrate: {
      1: z
        .boolean()
        .transform((on): z.output<typeof Light> => (on ? { state: "on" } : { state: "off" })),
    },
  })
  const restored = codec.restore(file(true))
  expectTypeOf(restored).toEqualTypeOf<Restored<z.output<typeof Light>>>()
  if (restored.status !== "ok") throw new Error(restored.status)
  const event = await decode(z.strictObject({ type: z.literal("toggle") }), { type: "toggle" })
  if (event.status !== "ok") throw new Error(event.status)
  const step = light.attempt(restored.value, event.value)
  if (step.status !== "accepted") throw new Error(step.status)
  const saved = codec.save(at(step))
  expectTypeOf(saved).toEqualTypeOf<Saved>()
  expect(saved).toEqual({ status: "ok", value: file({ state: "off" }, 2) })
})

it("decodes a wire event with an async validator and keeps its output type", async () => {
  const Edit = z.strictObject({
    type: z.literal("edit"),
    data: z
      .string()
      .trim()
      .min(1)
      .transform(async (text) => text.length),
  })
  const event = await decode(Edit, { type: "edit", data: " Hello  " })
  if (event.status !== "ok") throw new Error(event.status)
  expectTypeOf(event.value).toEqualTypeOf<{ type: "edit"; data: number }>()
  expect(event.value).toEqual({ type: "edit", data: 5 })
  const invalid = await decode(Edit, { type: "edit", data: " " })
  if (invalid.status !== "invalid") throw new Error(invalid.status)
  expect(invalid.issues[0]?.path).toEqual(["data"])
})

it("preserves async Zod validation issues and catches async exceptions in decode", async () => {
  const Join = z.strictObject({
    type: z.literal("join"),
    room: z.string().refine(async (room) => room !== "closed", "Room closed"),
  })
  const event = await decode(Join, { type: "join", room: "closed" })
  expect(event).toMatchObject({
    status: "invalid",
    issues: [{ message: "Room closed", path: ["room"] }],
  })
  const cause = new Error("Lookup unavailable")
  const failing = v.pipeAsync(
    v.object({ type: v.literal("join") }),
    v.checkAsync(async () => {
      throw cause
    }),
  )
  expect(await decode(failing, { type: "join" })).toEqual({ status: "schemaError", cause })
})

it("validates the saved bytes and restores the exact state union", () => {
  const codec = snapshot(State)
  const saved = codec.save(draft())
  if (saved.status !== "ok") throw new Error(saved.status)
  expect(saved.value).toBe(file(draft()))
  const restored = codec.restore(saved.value)
  if (restored.status !== "ok") throw new Error(restored.status)
  expectTypeOf(restored.value).toEqualTypeOf<State>()
  expect(restored.value).toEqual(draft())
  expect(codec.save(draft({ revision: -1 }))).toMatchObject({ status: "invalid" })
  expect(codec.restore(file({ state: "deleted" }))).toMatchObject({ status: "invalid" })
  expect(codec.restore(file({ ...draft(), extra: true }))).toMatchObject({ status: "invalid" })
})

it("decodes a supported old shape before migrating and validates the new state again", () => {
  const old = v.pipe(
    v.strictObject({ draft: v.string() }),
    v.transform(({ draft: text }) => draft({ text })),
  )
  const codec = snapshot(State, { version: 3, migrate: { 1: old } })
  expect(codec.restore(file({ draft: "Prior" }))).toEqual({
    status: "ok",
    value: draft({ text: "Prior" }),
  })
  expect(codec.restore(file({ draft: 12 }))).toMatchObject({ status: "invalid" })
  expect(codec.restore(file({ draft: "" }))).toMatchObject({ status: "invalid" })
  expect(codec.restore(file(draft(), 3))).toEqual({ status: "ok", value: draft() })
  for (const found of [2, 4]) {
    expect(codec.restore(file(draft(), found))).toEqual({
      status: "wrongVersion",
      expected: 3,
      found,
    })
  }
})

it("keeps validator exceptions distinct from rejected data and rejects async snapshot validators", () => {
  const cause = new Error("Validator crashed")
  const syncThrowing = v.pipe(
    v.object({ state: v.literal("editing") }),
    v.check(() => {
      throw cause
    }),
  )
  const codec = snapshot(syncThrowing)
  for (const result of [codec.restore(file(draft())), codec.save(draft())]) {
    expect(result).toEqual({ status: "schemaError", cause })
  }
  const asyncSchema = v.pipeAsync(
    v.object({ state: v.literal("editing") }),
    v.checkAsync(async () => true),
  )
  const asyncCodec = snapshot(asyncSchema)
  for (const result of [asyncCodec.restore(file(draft())), asyncCodec.save(draft())]) {
    expect(result.status).toBe("schemaError")
    if (result.status === "schemaError") expect(result.cause).toBeInstanceOf(TypeError)
  }
})

it("distinguishes malformed JSON from an invalid snapshot envelope", () => {
  const codec = snapshot(State)
  for (const input of ["", "[", "undefined", "🪸"]) {
    expect(codec.restore(input)).toMatchObject({ status: "invalidJSON" })
  }
  for (const input of [
    null,
    1,
    {},
    "null",
    "[]",
    "false",
    '{"version":1}',
    '{"value":{}}',
    '{"__proto__":{"version":1},"value":{}}',
    '{"value":{"state":"idle"},"version":1,"extra":42}',
    file(draft(), -1),
    file(draft(), 0.1),
  ]) {
    expect(codec.restore(input)).toEqual({ status: "invalidSnapshot" })
  }
})

it("checks a UTF-8 byte limit in both directions before parsing", () => {
  const state = draft({ text: "🍵" })
  const text = file(state)
  const maxBytes = new TextEncoder().encode(text).length
  const exact = snapshot(State, { maxBytes })
  expect(exact.save(state)).toEqual({ status: "ok", value: text })
  expect(exact.restore(text)).toEqual({ status: "ok", value: state })
  const small = snapshot(State, { maxBytes: maxBytes - 1 })
  const failure = { status: "tooLarge", maxBytes: maxBytes - 1 }
  expect(small.save(state)).toEqual(failure)
  expect(small.restore(text)).toEqual(failure)
  expect(small.restore("x".repeat(1_000_000))).toEqual(failure)
})

it("uses the supplied encoder for a non-JSON domain value", () => {
  const Counter = v.strictObject({
    state: v.literal("counter"),
    data: v.pipe(
      v.string(),
      v.regex(/^\d+$/),
      v.transform((n) => BigInt(n)),
    ),
  })
  const codec = snapshot(Counter, { encode: ({ state, data }) => ({ state, data: String(data) }) })
  const counter = { state: "counter", data: 2n ** 90n } as const
  const saved = codec.save(counter)
  if (saved.status !== "ok") throw new Error(saved.status)
  expect(codec.restore(saved.value)).toEqual({ status: "ok", value: counter })
  const broken = snapshot(Counter, { encode: ({ state }) => ({ state, data: "x" }) })
  expect(broken.save(counter)).toMatchObject({ status: "invalid" })
  // @ts-expect-error The schema consumes strings, so a bigint requires an encoder.
  snapshot(Counter)
  // @ts-expect-error Migration output must match the current schema input.
  snapshot(State, { version: 2, migrate: { 1: z.string() } })
})

it("returns a typed failure for cyclic, unsupported or lossy JSON data", () => {
  const codec = snapshot(z.object({ state: z.literal("held"), data: z.unknown() }))
  const hidden = Object.defineProperty({}, "secret", { value: 42 })
  const arrayWithProperty = Object.assign([1], { unit: "km" })
  const loop: unknown[] = []
  loop.push(loop)
  for (const value of [
    1n,
    NaN,
    -0,
    Infinity,
    Symbol(),
    new Set([1]),
    new Map(),
    loop,
    () => 1,
    hidden,
    arrayWithProperty,
    Array(2),
    new Date(0),
    { toJSON: () => 42 },
  ]) {
    expect(codec.save({ state: "held", data: value })).toMatchObject({ status: "encodeError" })
  }
})

it("reports an encoder failure before a write", () => {
  const cause = new Error("Missing field")
  const codec = snapshot(State, {
    encode() {
      throw cause
    },
  })
  expect(codec.save(draft())).toEqual({ status: "encodeError", cause })
})

it("rejects impossible codec settings at construction", () => {
  expect(() => snapshot(State, { maxBytes: 0 })).toThrow(RangeError)
  expect(() => snapshot(State, { version: NaN })).toThrow(RangeError)
  expect(() => snapshot(State, { version: 1, migrate: { 1: State } })).toThrow(RangeError)
})

it("accepts null options as default codec settings", () => {
  const codec = snapshot(State, null as never)
  const saved = codec.save(draft())
  expect(saved.status).toBe("ok")
})

it("derives a snapshot codec directly from a machine using f.schema and dataless rows", () => {
  const stepFields = z.strictObject({ index: z.number().int().min(1), name: z.string() })
  const wizard = f.machine(
    { state: "step", data: { index: 1, name: "" } },
    {
      step: f.on(f.schema(stepFields), {
        rename: f.stay(({ index }, { name }: { name: string }) => ({ index, name })),
        finish: "done",
      }),
      done: {},
    },
  )
  const codec = snapshot(wizard)
  const moved = at(accepted(wizard.next.rename({ name: "Ada" })))
  const saved = codec.save(moved)
  if (saved.status !== "ok") throw new Error(saved.status)
  const restored = codec.restore(saved.value)
  if (restored.status !== "ok") throw new Error(restored.status)
  expectTypeOf(restored.value).toEqualTypeOf<f.StateOf<typeof wizard>>()
  expect(restored.value).toEqual({ state: "step", data: { index: 1, name: "Ada" } })
  expect(codec.restore(file({ state: "done" }))).toEqual({ status: "ok", value: { state: "done" } })
  expect(codec.restore(file({ state: "done", data: 1 }))).toMatchObject({ status: "invalid" })
  expect(codec.restore(file({ state: "step", data: { index: 0, name: "Ada" } }))).toMatchObject({
    status: "invalid",
  })
  expect(codec.restore(file({ state: "ghost" }))).toMatchObject({ status: "invalid" })
})

it("requires per-state overrides for f.data and entry-transforming f.schema rows, and supports per-state encode", () => {
  const cart = f.machine("empty", {
    empty: { add: "filled", schedule: "scheduled" },
    filled: f.on(f.schema(z.strictObject({ units: z.string().regex(/^\d+$/).transform(Number) })), {
      clear: "empty",
    }),
    scheduled: f.on(f.data<{ at: Date }>, { clear: "empty" }),
  })
  // @ts-expect-error filled (transforming) and scheduled (trusted) both require state schemas
  expect(() => snapshot(cart)).toThrow('Missing state schema "scheduled"')
  expect(() =>
    snapshot(cart, {
      states: {
        filled: z.strictObject({ units: z.number().int().nonnegative() }),
        scheduled: {
          schema: z.strictObject({ at: z.iso.datetime().transform((s) => new Date(s)) }),
          encode: ({ at }) => ({ at: at.toISOString() }),
        },
        // @ts-expect-error unknown state key
        bogus: z.strictObject({}),
      },
    }),
  ).toThrow('Unknown state schema "bogus"')

  const codec = snapshot(cart, {
    version: 2,
    states: {
      filled: z.strictObject({ units: z.number().int().nonnegative() }),
      scheduled: {
        schema: z.strictObject({ at: z.iso.datetime().transform((s) => new Date(s)) }),
        encode: ({ at }) => ({ at: at.toISOString() }),
      },
    },
    migrate: {
      1: z
        .strictObject({ state: z.literal("scheduled"), atMs: z.number().int().nonnegative() })
        .transform(({ state, atMs }) => ({ state, data: { at: new Date(atMs).toISOString() } })),
    },
  })
  const at = new Date("2026-01-02T03:04:05.000Z")
  const saved = codec.save({ state: "scheduled", data: { at } })
  if (saved.status !== "ok") throw new Error(saved.status)
  expect(saved.value).toBe(file({ state: "scheduled", data: { at: at.toISOString() } }, 2))
  const restored = codec.restore(saved.value)
  if (restored.status !== "ok") throw new Error(restored.status)
  expect(restored.value).toEqual({ state: "scheduled", data: { at } })

  const migrated = codec.restore(file({ state: "scheduled", atMs: at.getTime() }, 1))
  expect(migrated).toEqual({ status: "ok", value: { state: "scheduled", data: { at } } })
})

it("rejects what a machine without history or data does not save", () => {
  const light = f.machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
  const restore = (value: unknown) => snapshot(light).restore(file(value))
  expect(restore({ state: "off", color: "red" })).toMatchObject({
    status: "invalid",
    issues: [{ path: ["color"], message: "Unexpected field" }],
  })
  expect(restore({ state: "off", data: 1 })).toMatchObject({
    status: "invalid",
    issues: [{ path: ["data"], message: 'Unexpected data for "off"' }],
  })
  expect(restore({ state: "off", history: {} })).toMatchObject({
    status: "invalid",
    issues: [{ path: ["history"], message: "Unexpected field" }],
  })
})

it("names a state schema that it cannot use", () => {
  const field = f.machine({ state: "open", data: "" }, { open: f.data<string> })
  const withState = (open: unknown) => () => snapshot(field, { states: { open } } as never)
  expect(withState({ schema: z.string() })).toThrow('Expected an encode function for state "open"')
  expect(withState({ encode: String })).toThrow("Expected Standard Schema v1")
  expect(withState(null)).toThrow("Expected Standard Schema v1")
})

it("automatically validates and normalizes history on nested history machines", () => {
  const pageSchema = z.strictObject({ page: z.number().int().min(1) })
  const book = f.machine("closed", {
    closed: { resume: compose.history("open"), reset: "open" },
    open: compose.nest("cover", {
      cover: { read: "reading" },
      reading: compose.nest("page", {
        page: f.on(f.schema(pageSchema), { turn: f.to("page") }),
      })(),
    })({ close: "closed" }),
  })
  const codec = snapshot(book)
  const closed = at(accepted(book.next.reset().next.read({ page: 5 })).next.close())
  const saved = codec.save(closed)
  if (saved.status !== "ok") throw new Error(saved.status)
  const restored = codec.restore(saved.value)
  if (restored.status !== "ok") throw new Error(restored.status)
  const app = f.actor(book, { initial: restored.value })
  app.view.send.resume!()
  expect(app.get()).toMatchObject({ state: "open.reading.page", data: { page: 5 } })
  const closedWith = (history: unknown) => codec.restore(file({ state: "closed", history }))
  expect(closedWith({ unknown: { state: "open.cover" } })).toMatchObject({
    status: "invalid",
    issues: [{ path: ["history", "unknown"] }],
  })
  expect(closedWith([])).toMatchObject({ status: "invalid", issues: [{ path: ["history"] }] })
  expect(closedWith({ open: { state: "closed" } })).toMatchObject({
    status: "invalid",
    issues: [{ path: ["history", "open", "state"] }],
  })
  expect(closedWith({ open: { state: "open.reading.page", data: { page: 0 } } })).toMatchObject({
    status: "invalid",
    issues: [{ path: ["history", "open", "data", "page"] }],
  })
})

it("sync persister loads, saves, removes, handles storage errors, and attaches passively without starting work", () => {
  let runs = 0
  const model = f.machine("idle", {
    idle: { start: "busy" },
    busy: f.on(f.schema(z.strictObject({ query: z.string() })), {
      edit: f.stay((_, { query }: { query: string }) => ({ query })),
      fetch: f.task(f.data<number>, {
        input: "query",
        done: f.to("done", (_, hits) => ({ hits })),
        fail: "idle",
      }),
    }),
    done: f.schema(z.strictObject({ hits: z.number() })),
  })
  const codec = snapshot(model)
  const { map, storage } = memorySyncStorage()
  const errors: unknown[] = []
  const store = persister(storage, codec, { onError: (error) => errors.push(error) })

  expect(store.load("q")).toEqual({ status: "missing" })

  const app = f.actor(model, {
    run: "observed",
    tasks: {
      async fetch() {
        runs++
        return 1
      },
    },
  })
  const stop = store.attach(app, "q")
  // Attaching must not start or pin background work.
  app.view.send.start!({ query: "paris" })
  expect(runs).toBe(0)
  expect(store.load("q")).toEqual({
    status: "ok",
    value: { state: "busy", data: { query: "paris" } },
  })

  app.view.send.edit!({ query: "lyon" })
  expect(store.load("q")).toEqual({
    status: "ok",
    value: { state: "busy", data: { query: "lyon" } },
  })

  stop()
  app.view.send.edit!({ query: "nice" })
  expect(store.load("q")).toEqual({
    status: "ok",
    value: { state: "busy", data: { query: "lyon" } },
  })

  // Restore into a new actor using initial: undefined | State without spread ceremony.
  const loaded = store.load("q")
  const resumed = f.actor(model, {
    initial: loaded.status === "ok" ? loaded.value : undefined,
    tasks: {
      async fetch() {
        return 2
      },
    },
  })
  expect(resumed.get()).toEqual({ state: "busy", data: { query: "lyon" } })

  expect(store.remove("q")).toEqual({ status: "ok" })
  expect(map.has("q")).toBe(false)

  // Storage failures become typed storageError and route to onError during attach.
  const quota = new Error("QuotaExceededError")
  const brokenStorage: SyncStorage = {
    getItem() {
      throw quota
    },
    setItem() {
      throw quota
    },
    removeItem() {
      throw quota
    },
  }
  const broken = persister(brokenStorage, codec, { onError: (error) => errors.push(error) })
  expect(broken.load("q")).toEqual({ status: "storageError", cause: quota })
  expect(broken.save("q", { state: "idle" })).toEqual({ status: "storageError", cause: quota })
  expect(broken.remove("q")).toEqual({ status: "storageError", cause: quota })
  const stopBroken = broken.attach(resumed, "q")
  expect(errors).toEqual([{ status: "storageError", cause: quota }])
  resumed.view.send.edit!({ query: "marseille" })
  expect(errors).toHaveLength(2)
  stopBroken()
  resumed.stop()
})

it("says that nothing was removed when the storage cannot remove", async () => {
  const entries = new Map([["q", file({ state: "idle" })]])
  const kept = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
  }
  const failure = {
    status: "storageError",
    cause: expect.objectContaining({ message: "This storage has no removeItem" }),
  }
  expect(persister(kept, snapshot(State)).remove("q")).toEqual(failure)
  expect(await asyncPersister(kept, snapshot(State)).remove("q")).toEqual(failure)
  expect(entries.has("q")).toBe(true)
})

it("asyncPersister serializes concurrent writes, coalesces throttled edits, and flushes cleanly", async () => {
  const model = f.machine(
    { state: "edit", data: { text: "" } },
    {
      edit: f.on(f.schema(z.strictObject({ text: z.string() })), {
        type: f.stay((_, { text }: { text: string }) => ({ text })),
      }),
    },
  )
  const codec = snapshot(model)
  const written: string[] = []
  let releaseFirst: (() => void) | undefined
  let call = 0
  const map = new Map<string, string>()
  const storage: AsyncStorage = {
    async getItem(key) {
      return map.get(key) ?? null
    },
    async setItem(key, value) {
      call++
      if (call === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
      }
      written.push(value)
      map.set(key, value)
    },
    async removeItem(key) {
      map.delete(key)
    },
  }

  for (const throttleMs of [-1, NaN, Infinity, "50" as never])
    expect(() => asyncPersister(storage, codec, { throttleMs })).toThrow(RangeError)
  const store = asyncPersister(storage, codec, { throttleMs: 50 })
  expect(await store.load("doc")).toEqual({ status: "missing" })

  const app = f.actor(model)
  const binding = store.attach(app, "doc")

  // The current state is written first. The edits coalesce behind it, so only "C" writes next.
  app.view.send.type!({ text: "A" })
  app.view.send.type!({ text: "B" })
  app.view.send.type!({ text: "C" })
  releaseFirst!()
  await binding.flush()

  expect(written.map((entry) => JSON.parse(entry))).toEqual([
    { version: 1, value: { state: "edit", data: { text: "" } } },
    { version: 1, value: { state: "edit", data: { text: "C" } } },
  ])
  expect(await store.load("doc")).toEqual({
    status: "ok",
    value: { state: "edit", data: { text: "C" } },
  })

  binding.stop()
  app.view.send.type!({ text: "D" })
  await binding.flush()
  expect(written).toHaveLength(2)
  expect(await store.remove("doc")).toEqual({ status: "ok" })
  expect(await store.load("doc")).toEqual({ status: "missing" })

  // Async storage errors become typed storageError and route to onError during attach.
  const failed = new Error("IDB closed")
  const errors: unknown[] = []
  const broken = asyncPersister(
    {
      async getItem() {
        throw failed
      },
      async setItem() {
        throw failed
      },
      async removeItem() {
        throw failed
      },
    },
    codec,
    { onError: (error) => errors.push(error) },
  )
  expect(await broken.load("doc")).toEqual({ status: "storageError", cause: failed })
  expect(await broken.save("doc", { state: "edit", data: { text: "X" } })).toEqual({
    status: "storageError",
    cause: failed,
  })
  expect(await broken.remove("doc")).toEqual({ status: "storageError", cause: failed })
  const brokenBinding = broken.attach(app, "doc")
  app.view.send.type!({ text: "E" })
  await brokenBinding.flush()
  brokenBinding.stop()
  // One write for the current state, one for the edit.
  expect(errors).toEqual([
    { status: "storageError", cause: failed },
    { status: "storageError", cause: failed },
  ])
})

describe("changes to one async entry", () => {
  const note = f.machine(
    { state: "editing", data: "" },
    { editing: f.on(f.schema(z.string()), { type: f.stay() }) },
  )
  /** A storage whose writes land when the test says so. */
  function slowStorage() {
    const entries = new Map<string, string>()
    const waiting: (() => void)[] = []
    const storage: AsyncStorage = {
      getItem: async (key) => entries.get(key) ?? null,
      setItem: (key, value) =>
        new Promise((resolve) => {
          waiting.push(() => {
            entries.set(key, value)
            resolve()
          })
        }),
      removeItem: async (key) => void entries.delete(key),
    }
    return {
      entries,
      storage,
      land: () => waiting.shift()!(),
      get writing() {
        return waiting.length
      },
    }
  }
  const text = (data: string) => file({ state: "editing", data })
  function editor(data = "") {
    const app = f.actor(note, { initial: { state: "editing", data } })
    onTestFinished(() => app.stop())
    return app
  }

  it("keeps an entry removed when a write of a stopped binding is still on its way", async () => {
    const disk = slowStorage()
    const store = asyncPersister(disk.storage, snapshot(note))
    const app = editor()
    const binding = store.attach(app, "draft")
    app.view.send.type("secret")
    binding.stop()
    const removed = store.remove("draft")
    disk.land()

    expect(await removed).toEqual({ status: "ok" })
    await binding.flush()
    expect([disk.writing, disk.entries.has("draft")]).toEqual([0, false])
  })

  it("lands the write of a new binding after the last one of the old binding", async () => {
    const disk = slowStorage()
    const store = asyncPersister(disk.storage, snapshot(note))
    const old = editor("a")
    const unmount = store.bind("draft").attach(old, { moved: true })
    old.view.send.type("old")
    unmount()
    const binding = store.attach(editor("new"), "draft")
    const flushed = binding.flush()
    expect(disk.writing).toBe(1)
    disk.land()
    await vi.waitFor(() => expect(disk.writing).toBe(1))
    disk.land()
    await flushed

    expect(disk.entries.get("draft")).toBe(text("new"))
    expect(disk.writing).toBe(0)
  })

  it("orders explicit saves with the writes of a binding, and leaves other entries alone", async () => {
    const disk = slowStorage()
    const store = asyncPersister(disk.storage, snapshot(note))
    store.attach(editor("a"), "draft")
    const saved = store.save("draft", { state: "editing", data: "b" })
    void store.save("other", { state: "editing", data: "c" })
    expect(disk.writing).toBe(2)
    disk.land()
    disk.land()
    await vi.waitFor(() => expect(disk.writing).toBe(1))
    expect(disk.entries).toEqual(
      new Map([
        ["draft", text("a")],
        ["other", text("c")],
      ]),
    )
    disk.land()

    expect(await saved).toEqual({ status: "ok", value: text("b") })
    expect(disk.entries.get("draft")).toBe(text("b"))
  })

  it("starts no write while an explicit save is still on its way", async () => {
    const disk = slowStorage()
    const store = asyncPersister(disk.storage, snapshot(note))
    const app = editor("a")
    const binding = store.attach(app, "draft")
    const saved = store.save("draft", { state: "editing", data: "b" })
    disk.land()
    await vi.waitFor(() => expect(disk.writing).toBe(1))
    app.view.send.type("c")
    expect(disk.writing).toBe(1)
    disk.land()
    await saved
    await vi.waitFor(() => expect(disk.writing).toBe(1))
    disk.land()
    await binding.flush()
    expect(disk.entries.get("draft")).toBe(text("c"))
  })

  it("follows the actor of a component only until it unmounts", async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const { map, storage } = memorySyncStorage()
    const app = editor("a")
    const unmount = asyncPersister(storage, snapshot(note))
      .bind("draft")
      .attach(app, { moved: false })
    app.view.send.type("b")
    unmount()
    app.view.send.type("c")
    await vi.advanceTimersByTimeAsync(0)
    expect(map.get("draft")).toBe(text("b"))
  })

  it.each(["save", "flush"] as const)(
    "a %s during the throttle keeps the next write waiting, however slow it lands",
    async (way) => {
      vi.useFakeTimers()
      onTestFinished(() => void vi.useRealTimers())
      const disk = slowStorage()
      const store = asyncPersister(disk.storage, snapshot(note), { throttleMs: 250 })
      const app = editor("a")
      const binding = store.attach(app, "draft")
      disk.land()
      await vi.advanceTimersByTimeAsync(10)
      app.view.send.type("b")
      const early = way === "flush" ? binding.flush() : store.save("draft", app.get())
      expect(disk.writing).toBe(1)
      await vi.advanceTimersByTimeAsync(1000)
      app.view.send.type("c")
      expect(disk.writing).toBe(1)
      disk.land()
      await vi.advanceTimersByTimeAsync(250)
      disk.land()
      await early
      expect(disk.entries.get("draft")).toBe(text("c"))
    },
  )

  it("flushes a change that waits for its turn, and spaces the writes after it again", async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const { map, storage } = memorySyncStorage()
    const app = editor("a")
    const store = asyncPersister(storage, snapshot(note), { throttleMs: 250 })
    const binding = store.attach(app, "draft")
    await vi.advanceTimersByTimeAsync(10)
    app.view.send.type("b")
    expect(map.get("draft")).toBe(text("a"))
    await binding.flush()
    expect(map.get("draft")).toBe(text("b"))

    app.view.send.type("c")
    await vi.advanceTimersByTimeAsync(10)
    app.view.send.type("d")
    await vi.advanceTimersByTimeAsync(200)
    expect(map.get("draft")).toBe(text("c"))
    await vi.advanceTimersByTimeAsync(50)
    expect(map.get("draft")).toBe(text("d"))
  })

  it("spaces writes by throttleMs even when each one lands before the next edit", async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const at: [ms: number, value: string][] = []
    const start = Date.now()
    const store = asyncPersister(
      {
        getItem: async () => null,
        setItem: async (_, value) => void at.push([Date.now() - start, value]),
        removeItem: async () => {},
      },
      snapshot(note),
      { throttleMs: 250 },
    )
    const app = editor()
    const binding = store.attach(app, "draft")
    for (let i = 1; i <= 10; i++) {
      await vi.advanceTimersByTimeAsync(20)
      app.view.send.type(String(i))
    }
    // Stopping ends the following, not the write that waits for its turn.
    binding.stop()
    await vi.advanceTimersByTimeAsync(1000)

    expect(at).toEqual([
      [0, text("")],
      [250, text("10")],
    ])
    expect(vi.getTimerCount()).toBe(0)
  })
})

it("reads undefined as a missing entry, as a plain map answers", async () => {
  const light = f.machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
  const storage = { getItem: () => undefined, setItem() {} } as unknown as SyncStorage
  expect(persister(storage, snapshot(light)).load("light")).toEqual({ status: "missing" })
  expect(await asyncPersister(storage, snapshot(light)).load("light")).toEqual({
    status: "missing",
  })
})

it("saves what the actor committed while it was being created", async () => {
  const count = f.machine(
    { state: "n", data: 0 },
    {
      n: f.on(f.schema(z.number()), {
        read: watch<number>()({ each: f.stay((_, n) => n), key: () => 0 }),
      }),
    },
  )
  const app = f.actor(count, { watch: { read: (_, { push }) => push(5) } })
  const sync = memorySyncStorage()
  persister(sync.storage, snapshot(count)).attach(app, "n")
  expect(JSON.parse(sync.map.get("n")!)).toEqual({ version: 1, value: { state: "n", data: 5 } })
  const later = memorySyncStorage()
  await asyncPersister(later.storage, snapshot(count)).attach(app, "n").flush()
  expect(later.map.get("n")).toBe(sync.map.get("n"))
  app.stop()
})

it("asks for a schema for every state that declares data, even undefined", () => {
  const model = f.machine({ state: "empty", data: undefined }, { empty: f.data<undefined> })
  // @ts-expect-error a declared state has no schema of its own
  expect(() => snapshot(model)).toThrow('Missing state schema "empty"')
  const codec = snapshot(model, { states: { empty: z.undefined() } })
  const saved = codec.save(model.initial)
  if (saved.status !== "ok") throw Error(saved.status)
  expect(codec.restore(saved.value)).toEqual({ status: "ok", value: { state: "empty" } })
})

it("a codec made from a union schema saves the state of a step or a view", () => {
  const editor = f.machine(
    { state: "editing", data: draft().data },
    {
      editing: f.on(f.data<Draft["data"]>, {
        type: f.stay(({ revision }, text: string) => ({ text, revision: revision + 1 })),
      }),
    },
  )
  const codec = snapshot(Draft)
  const app = f.actor(editor)
  const step = app.view.send.type("Bye")
  if (step.status !== "accepted") throw Error(step.status)
  const saved = { status: "ok", value: file(draft({ text: "Bye", revision: 2 })) }
  expect(codec.save(step)).toEqual(saved)
  expect(codec.save(app.view)).toEqual(saved)
  app.stop()
})

/** Collect what reaches the process instead of failing the test. */
function uncaught() {
  const causes: unknown[] = []
  const events = ["uncaughtException", "unhandledRejection"] as const
  const previous = events.map((event) => process.listeners(event as "uncaughtException"))
  const capture = (cause: unknown) => void causes.push(cause)
  for (const event of events) process.removeAllListeners(event).on(event, capture)
  onTestFinished(() => {
    events.forEach((event, i) => {
      process.removeListener(event, capture)
      for (const listener of previous[i]!) process.on(event, listener)
    })
  })
  return causes
}
const door = f.machine("shut", {
  shut: { open: f.to("opened", () => emit(undefined, "creak")) },
  opened: { shut: "shut" },
})
const bug = Error("bug in onError")
const buggy = () => {
  throw bug
}

it("a persister's onError that throws cannot stop a commit from reaching subscribers and outputs", async () => {
  const causes = uncaught()
  const { map, storage } = memorySyncStorage()
  let full = true
  const doors = persister(
    {
      ...storage,
      setItem(key, value) {
        if (full) throw Error("quota")
        storage.setItem(key, value)
      },
    },
    snapshot(door),
    { onError: buggy },
  )
  const outputs: string[] = []
  const seen: string[] = []
  const app = f.actor(door, { onOutput: (sound) => outputs.push(sound) })
  onTestFinished(() => app.stop())
  const stop = doors.attach(app, "door")
  app.subscribe(({ state }) => seen.push(state))
  expect(app.view.send.open!().status).toBe("accepted")
  expect({ seen, outputs }).toEqual({ seen: ["opened"], outputs: ["creak"] })
  await vi.waitFor(() => expect(causes).toEqual([bug, bug]))
  full = false
  app.attempt("shut")
  expect(map.get("door")).toBe(file({ state: "shut" }))
  stop()
  app.attempt("open")
  expect(map.get("door")).toBe(file({ state: "shut" }))
})

it("an async persister keeps writing after its onError throws", async () => {
  const causes = uncaught()
  const { map, storage } = memorySyncStorage()
  let full = true
  const doors = asyncPersister(
    {
      ...storage,
      async setItem(key, value) {
        if (full) throw Error("quota")
        storage.setItem(key, value)
      },
    },
    snapshot(door),
    { onError: buggy },
  )
  const app = f.actor(door, { onOutput() {} })
  onTestFinished(() => app.stop())
  const binding = doors.attach(app, "door")
  await binding.flush()
  await vi.waitFor(() => expect(causes).toEqual([bug]))
  full = false
  app.attempt("open")
  await binding.flush()
  expect(map.get("door")).toBe(file({ state: "opened" }))
})

it("a persister whose first save throws follows nothing", () => {
  const { map, storage } = memorySyncStorage()
  let saves = 0
  const store = persister(storage, {
    save(): Saved {
      if (!saves++) throw new Error("Cannot encode")
      return { status: "ok", value: "saved" }
    },
    restore: (): Restored<State> => ({ status: "invalidJSON", cause: undefined }),
  } as never)
  const app = f.actor(f.machine("shut", { shut: { open: "opened" }, opened: {} }))
  onTestFinished(() => app.stop())
  expect(() => store.attach(app as never, "door")).toThrow("Cannot encode")
  app.attempt("open")
  expect(map.size).toBe(0)
})

it("a storage that denies access to removeItem gives a storage error", async () => {
  const denied = new Error("Access denied")
  const light = f.machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
  const { map, storage } = memorySyncStorage()
  const locked: SyncStorage = {
    getItem: storage.getItem,
    setItem: storage.setItem,
    get removeItem(): never {
      throw denied
    },
  }
  const failure = { status: "storageError", cause: denied }
  expect(persister(locked, snapshot(light)).remove("light")).toEqual(failure)

  // The write that waits still goes out, since nothing removed the entry.
  const store = asyncPersister(locked, snapshot(light))
  const app = f.actor(light)
  onTestFinished(() => app.stop())
  const binding = store.attach(app, "light")
  app.attempt("toggle")
  expect(await store.remove("light")).toEqual(failure)
  await binding.flush()
  expect(map.get("light")).toBe(file({ state: "on" }))
})

it("an unreadable failure tells every way a read can fail, and no other", () => {
  type Failure = Extract<PersistFailure, { status: "unreadable" }>["loaded"]
  expectTypeOf<Failure["status"]>().toEqualTypeOf<
    Exclude<Loaded<State>["status"], "ok" | "missing">
  >()
})

it("reads an unreadable entry once, however many states it keeps out", () => {
  const { map, storage } = memorySyncStorage()
  map.set("light", "from another app")
  const light = f.machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
  const codec = snapshot(light)
  const restore = vi.fn(codec.restore)
  const store = persister(storage, { ...codec, restore }, { onError() {} })
  const app = own(light, { persist: store.bind("light") })
  onTestFinished(app.subscribe(() => {}))
  for (let i = 0; i < 5; i++) app.get().send.toggle()
  expect(restore).toHaveBeenCalledTimes(1)
  expect(map.get("light")).toBe("from another app")
  store.remove("light")
  app.get().send.toggle()
  expect(map.get("light")).toBe(file({ state: "off" }))
})
