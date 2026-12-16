import { expect, expectTypeOf, it } from "vitest"
import * as v from "valibot"
import { z } from "zod"
import { decode, snapshot } from "../src/persist.js"
import { machine } from "../src/index.js"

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

it("moves a restored machine with a decoded event and writes only the next state", async () => {
  const light = machine({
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
  const restored = await codec.restore(file(true))
  if (restored._tag !== "ok") throw new Error(restored._tag)
  const event = await decode(z.strictObject({ _tag: z.literal("toggle") }), { _tag: "toggle" })
  if (event._tag !== "ok") throw new Error(event._tag)
  const step = light.attempt(restored.value, event.value)
  if (step._tag !== "accepted") throw new Error(step._tag)
  expect(await codec.save(step.state)).toEqual({ _tag: "ok", value: file({ _tag: "off" }, 2) })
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

it("preserves async Zod validation issues", async () => {
  const Join = z.strictObject({
    _tag: z.literal("join"),
    room: z.string().refine(async (room) => room !== "closed", "Room closed"),
  })
  const event = await decode(Join, { _tag: "join", room: "closed" })
  expect(event).toMatchObject({
    _tag: "invalid",
    issues: [{ message: "Room closed", path: ["room"] }],
  })
})

it("validates the saved bytes and restores the exact state union", async () => {
  const codec = snapshot(State)
  const saved = await codec.save(draft())
  if (saved._tag !== "ok") throw new Error(saved._tag)
  expect(saved.value).toBe(file(draft()))
  const restored = await codec.restore(saved.value)
  if (restored._tag !== "ok") throw new Error(restored._tag)
  expectTypeOf(restored.value).toEqualTypeOf<State>()
  expect(restored.value).toEqual(draft())
  expect(await codec.save(draft({ revision: -1 }))).toMatchObject({ _tag: "invalid" })
  expect(await codec.restore(file({ _tag: "deleted" }))).toMatchObject({ _tag: "invalid" })
  expect(await codec.restore(file({ ...draft(), extra: true }))).toMatchObject({ _tag: "invalid" })
})

it("decodes a supported old shape before migrating and validates the new state again", async () => {
  const old = v.pipe(
    v.strictObject({ draft: v.string() }),
    v.transform(({ draft: text }) => draft({ text })),
  )
  const codec = snapshot(State, { version: 3, migrate: { 1: old } })
  expect(await codec.restore(file({ draft: "Prior" }))).toEqual({
    _tag: "ok",
    value: draft({ text: "Prior" }),
  })
  expect(await codec.restore(file({ draft: 12 }))).toMatchObject({ _tag: "invalid" })
  expect(await codec.restore(file({ draft: "" }))).toMatchObject({ _tag: "invalid" })
  expect(await codec.restore(file(draft(), 3))).toEqual({ _tag: "ok", value: draft() })
  for (const found of [2, 4]) {
    expect(await codec.restore(file(draft(), found))).toEqual({
      _tag: "wrongVersion",
      expected: 3,
      found,
    })
  }
})

it("keeps validator exceptions distinct from rejected data", async () => {
  const cause = new Error("Lookup unavailable")
  const schema = v.pipeAsync(
    v.object({ _tag: v.literal("editing") }),
    v.checkAsync(async () => {
      throw cause
    }),
  )
  const codec = snapshot(schema)
  for (const result of [await codec.restore(file(draft())), await codec.save(draft())]) {
    expect(result).toEqual({ _tag: "schemaError", cause })
  }
})

it("distinguishes malformed JSON from an invalid snapshot envelope", async () => {
  const codec = snapshot(State)
  for (const input of ["", "[", "undefined", "🪸"]) {
    expect(await codec.restore(input)).toMatchObject({ _tag: "invalidJSON" })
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
    expect(await codec.restore(input)).toEqual({ _tag: "invalidSnapshot" })
  }
})

it("checks a UTF-8 byte limit in both directions before parsing", async () => {
  const state = draft({ text: "🍵" })
  const text = file(state)
  const maxBytes = new TextEncoder().encode(text).length
  const exact = snapshot(State, { maxBytes })
  expect(await exact.save(state)).toEqual({ _tag: "ok", value: text })
  expect(await exact.restore(text)).toEqual({ _tag: "ok", value: state })
  const small = snapshot(State, { maxBytes: maxBytes - 1 })
  const failure = { _tag: "tooLarge", maxBytes: maxBytes - 1 }
  expect(await small.save(state)).toEqual(failure)
  expect(await small.restore(text)).toEqual(failure)
  expect(await small.restore("x".repeat(1_000_000))).toEqual(failure)
})

it("uses the supplied encoder for a non-JSON domain value", async () => {
  const Counter = v.strictObject({
    _tag: v.literal("counter"),
    count: v.pipe(
      v.string(),
      v.regex(/^\d+$/),
      v.transform((n) => BigInt(n)),
    ),
  })
  const codec = snapshot(Counter, { encode: ({ _tag, count }) => ({ _tag, count: String(count) }) })
  const saved = await codec.save({ _tag: "counter", count: 2n ** 90n })
  if (saved._tag !== "ok") throw new Error(saved._tag)
  expect(await codec.restore(saved.value)).toEqual({
    _tag: "ok",
    value: { _tag: "counter", count: 2n ** 90n },
  })
  const broken = snapshot(Counter, { encode: ({ _tag }) => ({ _tag, count: "x" }) })
  expect(await broken.save({ _tag: "counter", count: 1n })).toMatchObject({ _tag: "invalid" })
  // @ts-expect-error The schema consumes strings, so a bigint requires an encoder.
  snapshot(Counter)
  // @ts-expect-error Migration output must match the current schema input.
  snapshot(State, { version: 2, migrate: { 1: z.string() } })
})

it("returns a typed failure for cyclic, unsupported or lossy JSON data", async () => {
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
    expect(await codec.save({ _tag: "data", value })).toMatchObject({ _tag: "encodeError" })
  }
})

it("reports an encoder failure before a write", async () => {
  const cause = new Error("Missing field")
  const codec = snapshot(State, {
    encode() {
      throw cause
    },
  })
  expect(await codec.save(draft())).toEqual({ _tag: "encodeError", cause })
})

it("rejects impossible codec settings at construction", () => {
  expect(() => snapshot(State, { maxBytes: 0 })).toThrow(RangeError)
  expect(() => snapshot(State, { version: NaN })).toThrow(RangeError)
  expect(() => snapshot(State, { version: 1, migrate: { 1: State } })).toThrow(RangeError)
})

it("accepts null options as default codec settings", async () => {
  const codec = snapshot(State, null as never)
  const saved = await codec.save(draft())
  expect(saved._tag).toBe("ok")
})
