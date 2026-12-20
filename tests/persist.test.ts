import { expect, expectTypeOf, it } from "vitest"
import * as v from "valibot"
import { z } from "zod"
import {
  asyncPersister,
  decode,
  persister,
  snapshot,
  type AsyncStorage,
  type Restored,
  type Saved,
  type SyncStorage,
} from "../src/persist.js"
import * as f from "../src/index.js"

const Draft = z.strictObject({
  _tag: z.literal("editing"),
  text: z.string().min(1),
  revision: z.number().int().nonnegative(),
})
const State = z.discriminatedUnion("_tag", [z.strictObject({ _tag: z.literal("idle") }), Draft])
type State = z.output<typeof State>
const draft = (fields: Partial<z.output<typeof Draft>> = {}): z.output<typeof Draft> => ({
  _tag: "editing",
  text: "Hello",
  revision: 1,
  ...fields,
})
const file = (state: unknown, version = 1) => JSON.stringify({ version, state })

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
    z.strictObject({ _tag: z.literal("off") }),
    z.strictObject({ _tag: z.literal("on") }),
  ])
  const codec = snapshot(Light, {
    version: 2,
    migrate: {
      1: z.boolean().transform((on): z.output<typeof Light> => (on ? { _tag: "on" } : { _tag: "off" })),
    },
  })
  const restored = codec.restore(file(true))
  expectTypeOf(restored).toEqualTypeOf<Restored<z.output<typeof Light>>>()
  if (restored._tag !== "ok") throw new Error(restored._tag)
  const event = await decode(z.strictObject({ _tag: z.literal("toggle") }), { _tag: "toggle" })
  if (event._tag !== "ok") throw new Error(event._tag)
  const step = light.attempt(restored.value, event.value)
  if (step._tag !== "accepted") throw new Error(step._tag)
  const saved = codec.save(step.state)
  expectTypeOf(saved).toEqualTypeOf<Saved>()
  expect(saved).toEqual({ _tag: "ok", value: file({ _tag: "off" }, 2) })
})

it("decodes a wire event with an async validator and keeps its output type", async () => {
  const Edit = z.strictObject({
    _tag: z.literal("edit"),
    text: z
      .string()
      .trim()
      .min(1)
      .transform(async (text) => text.length),
  })
  const event = await decode(Edit, { _tag: "edit", text: " Hello  " })
  if (event._tag !== "ok") throw new Error(event._tag)
  expectTypeOf(event.value).toEqualTypeOf<{ _tag: "edit"; text: number }>()
  expect(event.value).toEqual({ _tag: "edit", text: 5 })
  const invalid = await decode(Edit, { _tag: "edit", text: " " })
  if (invalid._tag !== "invalid") throw new Error(invalid._tag)
  expect(invalid.issues[0]?.path).toEqual(["text"])
})

it("preserves async Zod validation issues and catches async exceptions in decode", async () => {
  const Join = z.strictObject({
    _tag: z.literal("join"),
    room: z.string().refine(async (room) => room !== "closed", "Room closed"),
  })
  const event = await decode(Join, { _tag: "join", room: "closed" })
  expect(event).toMatchObject({
    _tag: "invalid",
    issues: [{ message: "Room closed", path: ["room"] }],
  })
  const cause = new Error("Lookup unavailable")
  const failing = v.pipeAsync(
    v.object({ _tag: v.literal("join") }),
    v.checkAsync(async () => {
      throw cause
    }),
  )
  expect(await decode(failing, { _tag: "join" })).toEqual({ _tag: "schemaError", cause })
})

it("validates the saved bytes and restores the exact state union", () => {
  const codec = snapshot(State)
  const saved = codec.save(draft())
  if (saved._tag !== "ok") throw new Error(saved._tag)
  expect(saved.value).toBe(file(draft()))
  const restored = codec.restore(saved.value)
  if (restored._tag !== "ok") throw new Error(restored._tag)
  expectTypeOf(restored.value).toEqualTypeOf<State>()
  expect(restored.value).toEqual(draft())
  expect(codec.save(draft({ revision: -1 }))).toMatchObject({ _tag: "invalid" })
  expect(codec.restore(file({ _tag: "deleted" }))).toMatchObject({ _tag: "invalid" })
  expect(codec.restore(file({ ...draft(), extra: true }))).toMatchObject({ _tag: "invalid" })
})

it("decodes a supported old shape before migrating and validates the new state again", () => {
  const old = v.pipe(
    v.strictObject({ draft: v.string() }),
    v.transform(({ draft: text }) => draft({ text })),
  )
  const codec = snapshot(State, { version: 3, migrate: { 1: old } })
  expect(codec.restore(file({ draft: "Prior" }))).toEqual({
    _tag: "ok",
    value: draft({ text: "Prior" }),
  })
  expect(codec.restore(file({ draft: 12 }))).toMatchObject({ _tag: "invalid" })
  expect(codec.restore(file({ draft: "" }))).toMatchObject({ _tag: "invalid" })
  expect(codec.restore(file(draft(), 3))).toEqual({ _tag: "ok", value: draft() })
  for (const found of [2, 4]) {
    expect(codec.restore(file(draft(), found))).toEqual({
      _tag: "wrongVersion",
      expected: 3,
      found,
    })
  }
})

it("keeps validator exceptions distinct from rejected data and rejects async snapshot validators", () => {
  const cause = new Error("Validator crashed")
  const syncThrowing = v.pipe(
    v.object({ _tag: v.literal("editing") }),
    v.check(() => {
      throw cause
    }),
  )
  const codec = snapshot(syncThrowing)
  for (const result of [codec.restore(file(draft())), codec.save(draft())]) {
    expect(result).toEqual({ _tag: "schemaError", cause })
  }
  const asyncSchema = v.pipeAsync(
    v.object({ _tag: v.literal("editing") }),
    v.checkAsync(async () => true),
  )
  const asyncCodec = snapshot(asyncSchema)
  for (const result of [asyncCodec.restore(file(draft())), asyncCodec.save(draft())]) {
    expect(result._tag).toBe("schemaError")
    if (result._tag === "schemaError") expect(result.cause).toBeInstanceOf(TypeError)
  }
})

it("distinguishes malformed JSON from an invalid snapshot envelope", () => {
  const codec = snapshot(State)
  for (const input of ["", "[", "undefined", "🪸"]) {
    expect(codec.restore(input)).toMatchObject({ _tag: "invalidJSON" })
  }
  for (const input of [
    null,
    1,
    {},
    "null",
    "[]",
    "false",
    '{"version":1}',
    '{"state":{}}',
    '{"__proto__":{"version":1},"state":{}}',
    '{"state":{"_tag":"idle"},"version":1,"extra":42}',
    file(draft(), -1),
    file(draft(), 0.1),
  ]) {
    expect(codec.restore(input)).toEqual({ _tag: "invalidSnapshot" })
  }
})

it("checks a UTF-8 byte limit in both directions before parsing", () => {
  const state = draft({ text: "🍵" })
  const text = file(state)
  const maxBytes = new TextEncoder().encode(text).length
  const exact = snapshot(State, { maxBytes })
  expect(exact.save(state)).toEqual({ _tag: "ok", value: text })
  expect(exact.restore(text)).toEqual({ _tag: "ok", value: state })
  const small = snapshot(State, { maxBytes: maxBytes - 1 })
  const failure = { _tag: "tooLarge", maxBytes: maxBytes - 1 }
  expect(small.save(state)).toEqual(failure)
  expect(small.restore(text)).toEqual(failure)
  expect(small.restore("x".repeat(1_000_000))).toEqual(failure)
})

it("uses the supplied encoder for a non-JSON domain value", () => {
  const Counter = v.strictObject({
    _tag: v.literal("counter"),
    count: v.pipe(
      v.string(),
      v.regex(/^\d+$/),
      v.transform((n) => BigInt(n)),
    ),
  })
  const codec = snapshot(Counter, { encode: ({ _tag, count }) => ({ _tag, count: String(count) }) })
  const saved = codec.save({ _tag: "counter", count: 2n ** 90n })
  if (saved._tag !== "ok") throw new Error(saved._tag)
  expect(codec.restore(saved.value)).toEqual({
    _tag: "ok",
    value: { _tag: "counter", count: 2n ** 90n },
  })
  const broken = snapshot(Counter, { encode: ({ _tag }) => ({ _tag, count: "x" }) })
  expect(broken.save({ _tag: "counter", count: 1n })).toMatchObject({ _tag: "invalid" })
  // @ts-expect-error The schema consumes strings, so a bigint requires an encoder.
  snapshot(Counter)
  // @ts-expect-error Migration output must match the current schema input.
  snapshot(State, { version: 2, migrate: { 1: z.string() } })
})

it("returns a typed failure for cyclic, unsupported or lossy JSON data", () => {
  const codec = snapshot(z.object({ _tag: z.literal("data"), value: z.unknown() }))
  const hidden = Object.defineProperty({}, "secret", { value: 42 })
  const forgedHistory = Object.defineProperty({}, "_history", { value: { open: { _tag: "open.a" } } })
  const arrayWithProperty = Object.assign([1], { unit: "km" })
  const loop: unknown[] = []
  loop.push(loop)
  for (const value of [
    1n,
    undefined,
    NaN,
    -0,
    Infinity,
    Symbol(),
    new Set([1]),
    new Map(),
    loop,
    () => 1,
    hidden,
    forgedHistory,
    arrayWithProperty,
    Array(2),
    new Date(0),
    { toJSON: () => 42 },
  ]) {
    expect(codec.save({ _tag: "data", value })).toMatchObject({ _tag: "encodeError" })
  }
})

it("reports an encoder failure before a write", () => {
  const cause = new Error("Missing field")
  const codec = snapshot(State, {
    encode() {
      throw cause
    },
  })
  expect(codec.save(draft())).toEqual({ _tag: "encodeError", cause })
})

it("rejects impossible codec settings at construction", () => {
  expect(() => snapshot(State, { maxBytes: 0 })).toThrow(RangeError)
  expect(() => snapshot(State, { version: NaN })).toThrow(RangeError)
  expect(() => snapshot(State, { version: 1, migrate: { 1: State } })).toThrow(RangeError)
})

it("accepts null options as default codec settings", () => {
  const codec = snapshot(State, null as never)
  const saved = codec.save(draft())
  expect(saved._tag).toBe("ok")
})

it("derives a snapshot codec directly from a machine using f.schema and dataless rows", () => {
  const stepFields = z.strictObject({ index: z.number().int().min(1), name: z.string() })
  const wizard = f.machine(
    { _tag: "step", index: 1, name: "" },
    {
      step: f.schema(stepFields)({
        rename: f.stay(({ index }, { name }: { name: string }) => ({ index, name })),
        finish: "done",
      }),
      done: {},
    },
  )
  const codec = snapshot(wizard)
  const moved = wizard.next.rename({ name: "Ada" }).state
  const saved = codec.save(moved)
  if (saved._tag !== "ok") throw new Error(saved._tag)
  const restored = codec.restore(saved.value)
  if (restored._tag !== "ok") throw new Error(restored._tag)
  expectTypeOf(restored.value).toEqualTypeOf<f.StateOf<typeof wizard>>()
  expect(restored.value).toEqual({ _tag: "step", index: 1, name: "Ada" })
  expect(codec.restore(file({ _tag: "done" }))).toEqual({ _tag: "ok", value: { _tag: "done" } })
  expect(codec.restore(file({ _tag: "done", extra: 1 }))).toMatchObject({ _tag: "invalid" })
  expect(codec.restore(file({ _tag: "step", index: 0, name: "Ada" }))).toMatchObject({
    _tag: "invalid",
  })
  expect(codec.restore(file({ _tag: "ghost" }))).toMatchObject({ _tag: "invalid" })
})

it("requires per-state overrides for f.state and entry-transforming f.schema rows, and supports per-state encode", () => {
  const cart = f.machine("empty", {
    empty: { add: "filled", schedule: "scheduled" },
    filled: f.schema(z.strictObject({ units: z.string().regex(/^\d+$/).transform(Number) }))({
      clear: "empty",
    }),
    scheduled: f.state<{ at: Date }>()({ clear: "empty" }),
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
        .strictObject({ _tag: z.literal("scheduled"), atMs: z.number().int().nonnegative() })
        .transform(({ _tag, atMs }) => ({ _tag, at: new Date(atMs).toISOString() })),
    },
  })
  const at = new Date("2026-01-02T03:04:05.000Z")
  const saved = codec.save({ _tag: "scheduled", at })
  if (saved._tag !== "ok") throw new Error(saved._tag)
  expect(saved.value).toBe(file({ _tag: "scheduled", at: at.toISOString() }, 2))
  const restored = codec.restore(saved.value)
  if (restored._tag !== "ok") throw new Error(restored._tag)
  expect(restored.value).toEqual({ _tag: "scheduled", at })

  const migrated = codec.restore(file({ _tag: "scheduled", atMs: at.getTime() }, 1))
  expect(migrated).toEqual({ _tag: "ok", value: { _tag: "scheduled", at } })
})

it("automatically validates and normalizes _history on nested history machines", () => {
  const pageSchema = z.strictObject({ page: z.number().int().min(1) })
  const book = f.machine("closed", {
    closed: { resume: f.history("open"), reset: "open" },
    open: f.nest("cover", {
      cover: { read: "reading" },
      reading: f.nest("page", {
        page: f.schema(pageSchema)({ turn: "page" }),
      })(),
    })({ close: "closed" }),
  })
  const codec = snapshot(book)
  const closed = book.next.reset().next.read({ page: 5 }).next.close().state
  const saved = codec.save(closed)
  if (saved._tag !== "ok") throw new Error(saved._tag)
  const restored = codec.restore(saved.value)
  if (restored._tag !== "ok") throw new Error(restored._tag)
  const app = f.actor(book, { initial: restored.value })
  app.at("closed")!.resume()
  expect(app.get()).toEqual({ _tag: "open.reading.page", page: 5 })
  expect(
    codec.restore(file({ _tag: "closed", _history: { unknown: { _tag: "open.cover" } } })),
  ).toMatchObject({
    _tag: "invalid",
    issues: [{ path: ["_history", "unknown"] }],
  })
  expect(codec.restore(file({ _tag: "closed", _history: { open: { _tag: "closed" } } }))).toMatchObject(
    {
      _tag: "invalid",
      issues: [{ path: ["_history", "open", "_tag"] }],
    },
  )
  expect(
    codec.restore(file({ _tag: "closed", _history: { open: { _tag: "open.reading.page", page: 0 } } })),
  ).toMatchObject({
    _tag: "invalid",
    issues: [{ path: ["_history", "open", "page"] }],
  })
})

it("sync persister loads, saves, removes, handles storage errors, and attaches passively without starting work", () => {
  let runs = 0
  const model = f.machine("idle", {
    idle: { start: "busy" },
    busy: f.schema(z.strictObject({ query: z.string() }))({
      edit: f.stay((_, { query }: { query: string }) => ({ query })),
      fetch: f.task<number>()({
        input: "query",
        done: f.to("done", (_, hits) => ({ hits })),
        fail: "idle",
      }),
    }),
    done: f.schema(z.strictObject({ hits: z.number() }))({}),
  })
  const codec = snapshot(model)
  const { map, storage } = memorySyncStorage()
  const errors: unknown[] = []
  const store = persister(storage, codec, { onError: (error) => errors.push(error) })

  expect(store.load("q")).toEqual({ _tag: "missing" })

  const app = f.actor(model, {
    tasks: {
      async fetch() {
        runs++
        return 1
      },
    },
  })
  const stop = store.attach(app, "q")
  // Attaching must not start or pin background work.
  app.at("idle")!.start({ query: "paris" })
  expect(runs).toBe(0)
  expect(store.load("q")).toEqual({ _tag: "ok", value: { _tag: "busy", query: "paris" } })

  app.at("busy")!.edit({ query: "lyon" })
  expect(store.load("q")).toEqual({ _tag: "ok", value: { _tag: "busy", query: "lyon" } })

  stop()
  app.at("busy")!.edit({ query: "nice" })
  expect(store.load("q")).toEqual({ _tag: "ok", value: { _tag: "busy", query: "lyon" } })

  // Restore into a new actor using initial: undefined | State without spread ceremony.
  const loaded = store.load("q")
  const resumed = f.actor(model, {
    initial: loaded._tag === "ok" ? loaded.value : undefined,
    tasks: {
      async fetch() {
        return 2
      },
    },
  })
  expect(resumed.get()).toEqual({ _tag: "busy", query: "lyon" })

  expect(store.remove("q")).toEqual({ _tag: "ok" })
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
  expect(broken.load("q")).toEqual({ _tag: "storageError", cause: quota })
  expect(broken.save("q", { _tag: "idle" })).toEqual({ _tag: "storageError", cause: quota })
  expect(broken.remove("q")).toEqual({ _tag: "storageError", cause: quota })
  const stopBroken = broken.attach(resumed, "q")
  resumed.at("busy")!.edit({ query: "marseille" })
  expect(errors).toEqual([{ _tag: "storageError", cause: quota }])
  stopBroken()
  resumed.stop()
})

it("asyncPersister serializes concurrent writes, coalesces throttled edits, and flushes cleanly", async () => {
  const model = f.machine(
    { _tag: "edit", text: "" },
    {
      edit: f.schema(z.strictObject({ text: z.string() }))({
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

  expect(() => asyncPersister(storage, codec, { throttleMs: -1 })).toThrow(RangeError)
  const store = asyncPersister(storage, codec, { throttleMs: 50 })
  expect(await store.load("doc")).toEqual({ _tag: "missing" })

  const app = f.actor(model)
  const binding = store.attach(app, "doc")

  // First write enters in-flight; second and third coalesce so only "C" writes next.
  app.at("edit")!.type({ text: "A" })
  app.at("edit")!.type({ text: "B" })
  app.at("edit")!.type({ text: "C" })
  releaseFirst!()
  await binding.flush()

  expect(written.map((entry) => JSON.parse(entry))).toEqual([
    { version: 1, state: { _tag: "edit", text: "A" } },
    { version: 1, state: { _tag: "edit", text: "C" } },
  ])
  expect(await store.load("doc")).toEqual({ _tag: "ok", value: { _tag: "edit", text: "C" } })

  binding.stop()
  app.at("edit")!.type({ text: "D" })
  await binding.flush()
  expect(written).toHaveLength(2)
  expect(await store.remove("doc")).toEqual({ _tag: "ok" })
  expect(await store.load("doc")).toEqual({ _tag: "missing" })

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
  expect(await broken.load("doc")).toEqual({ _tag: "storageError", cause: failed })
  expect(await broken.save("doc", { _tag: "edit", text: "X" })).toEqual({
    _tag: "storageError",
    cause: failed,
  })
  expect(await broken.remove("doc")).toEqual({ _tag: "storageError", cause: failed })
  const brokenBinding = broken.attach(app, "doc")
  app.at("edit")!.type({ text: "E" })
  await brokenBinding.flush()
  brokenBinding.stop()
  expect(errors).toEqual([{ _tag: "storageError", cause: failed }])
})
