import { invalid } from "./model.js"
import type { Issue, Schema } from "./schema.js"

let encoder: TextEncoder | undefined
/** Marks a codec that saves a parent with its children, which a persister has to follow too. */
export const treeCodec = Symbol("treeCodec")

type Ok<A> = { readonly status: "ok"; readonly value: A }
type Invalid =
  | { readonly status: "invalid"; readonly issues: readonly Issue[] }
  | { readonly status: "schemaError"; readonly cause: unknown }

export type Decoded<A> = Ok<A> | Invalid

/** Decode a wire value before sending it to an actor. Preserves transformations and issue paths. */
export async function decode<A>(schema: Schema<A>, input: unknown): Promise<Decoded<A>> {
  try {
    const result = await schema["~standard"].validate(input)
    return result.issues
      ? { status: "invalid", issues: result.issues }
      : { status: "ok", value: result.value }
  } catch (cause) {
    return { status: "schemaError", cause }
  }
}

export function validateSync<A>(schema: Schema<A>, input: unknown): Decoded<A> {
  try {
    const result = schema["~standard"].validate(input)
    if (result && typeof result === "object" && "then" in result) {
      void Promise.resolve(result).catch(() => {})
      return {
        status: "schemaError",
        cause: new TypeError(
          "Snapshot schemas must validate synchronously. Use decode for async validation.",
        ),
      }
    }
    return result.issues
      ? { status: "invalid", issues: result.issues }
      : { status: "ok", value: result.value }
  } catch (cause) {
    return { status: "schemaError", cause }
  }
}

type TooLarge = { readonly status: "tooLarge"; readonly maxBytes: number }

export type Saved =
  | Ok<string>
  | Invalid
  | TooLarge
  | { readonly status: "encodeError"; readonly cause: unknown }

export type Restored<S> =
  | Ok<S>
  | Invalid
  | TooLarge
  | { readonly status: "invalidJSON"; readonly cause: unknown }
  | { readonly status: "invalidSnapshot" }
  | { readonly status: "wrongVersion"; readonly expected: number; readonly found: number }

export type Options<I = unknown> = {
  /** Non-negative integer. Defaults to 1. */
  readonly version?: number
  /** One schema per accepted older version. Each returns the current schema's input. */
  readonly migrate?: Readonly<Record<number, Schema<I>>>
  /** UTF-8 bytes for the whole envelope. Defaults to 1 MiB. */
  readonly maxBytes?: number
}

export type Encoder<S, I> = { readonly encode: (state: S) => I }

export interface Codec<S> {
  readonly save: (state: S) => Saved
  readonly restore: (text: unknown) => Restored<S>
}

export function codec<S, I>(
  schema: Schema<S, I>,
  options: Options<I> & Partial<Encoder<S, I>>,
): Codec<S> {
  const { version = 1, maxBytes = 1_048_576, migrate = {}, encode } = options
  if (!isVersion(version)) throw new RangeError("version must be a non-negative safe integer")
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError("maxBytes must be a positive safe integer")
  const migrations = new Map<number, Schema<I>>()
  for (const [key, migration] of Object.entries(migrate)) {
    const from = Number(key)
    if (!isVersion(from) || from >= version || String(from) !== key)
      throw new RangeError(
        `Migration version "${key}" must be an integer between 0 and ${version - 1}`,
      )
    migrations.set(from, migration)
  }

  const tooLarge: TooLarge = { status: "tooLarge", maxBytes }
  const exceedsLimit = (text: string) =>
    text.length > maxBytes ||
    (text.length * 3 > maxBytes && (encoder ??= new TextEncoder()).encode(text).length > maxBytes)

  return {
    save(state) {
      try {
        const text = JSON.stringify({ version, value: encode ? encode(state) : state }, jsonField)
        if (exceedsLimit(text)) return tooLarge
        // Check the bytes we will actually write, before committing them to storage.
        const wire: unknown = JSON.parse(text)
        if (!isEnvelope(wire)) invalid("Invalid snapshot envelope")
        const checked = validateSync(schema, wire.value)
        return checked.status === "ok" ? { status: "ok", value: text } : checked
      } catch (cause) {
        return { status: "encodeError", cause }
      }
    },
    restore(text) {
      if (typeof text !== "string") return { status: "invalidSnapshot" }
      if (exceedsLimit(text)) return tooLarge
      let wire: unknown
      try {
        wire = JSON.parse(text)
      } catch (cause) {
        return { status: "invalidJSON", cause }
      }
      if (!isEnvelope(wire)) return { status: "invalidSnapshot" }
      if (wire.version === version) return validateSync(schema, wire.value)
      const migration = migrations.get(wire.version)
      if (!migration) return { status: "wrongVersion", expected: version, found: wire.version }
      const result = validateSync(migration, wire.value)
      return result.status === "ok" ? validateSync(schema, result.value) : result
    },
  }
}

function isVersion(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function pair(value: unknown, first: string, second: string): value is Record<string, unknown> {
  return (
    record(value) &&
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, first) &&
    Object.hasOwn(value, second)
  )
}

function isEnvelope(
  value: unknown,
): value is { readonly version: number; readonly value: unknown } {
  return pair(value, "value", "version") && isVersion(value.version)
}

export function isSchema(value: unknown): value is Schema<unknown> {
  if (!record(value) || !("~standard" in value)) return false
  const standard = (value as Schema<unknown>)["~standard"]
  return standard?.version === 1 && typeof standard.validate === "function"
}

// Reject values JSON.stringify silently drops or changes. Rich states can supply an encoder.
function jsonField(this: object, key: string, value: unknown): unknown {
  const field = Object.getOwnPropertyDescriptor(this, key)
  if (!field?.enumerable || !("value" in field) || !Object.is(field.value, value))
    invalid(`Field "${key}" must be a plain data property. Supply an encode function.`)
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value)
    const keys = Reflect.ownKeys(value)
    if (Array.isArray(value)) {
      // The one non-index own property is length. The replacer visits holes too.
      if (keys.length === value.length + 1) return value
    } else if (prototype === null || prototype === Object.prototype) {
      if (keys.length === Object.keys(value).length) return value
    }
  }
  invalid(`Cannot save field "${key}" as JSON. Supply an encode function.`)
}

export type Path = readonly (string | number)[]
export function reject(path: Path, message: string): Invalid {
  return { status: "invalid", issues: [{ path, message }] }
}
export function at(path: Path, issues: readonly Issue[]): Invalid {
  return {
    status: "invalid",
    issues: issues.map((issue) => ({ ...issue, path: [...path, ...(issue.path ?? [])] })),
  }
}
