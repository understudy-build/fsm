import type { Tagged } from "./model.js"

/** Standard Schema validation issue, including the path supplied by the validator. */
export type Issue = {
  readonly message: string
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined
}

type Validation<A> =
  | { readonly value: A; readonly issues?: undefined }
  | { readonly issues: readonly Issue[] }

type Schema<A, I = unknown> = {
  readonly "~standard": {
    readonly version: 1
    readonly types?: { readonly input: I; readonly output: A } | undefined
    readonly validate: (input: unknown) => Validation<A> | Promise<Validation<A>>
  }
}

type Ok<A> = { readonly _tag: "ok"; readonly value: A }
type Invalid =
  | { readonly _tag: "invalid"; readonly issues: readonly Issue[] }
  | { readonly _tag: "schemaError"; readonly cause: unknown }

export type Decoded<A> = Ok<A> | Invalid

/** Decode a wire value before sending it to an actor. Preserves transformations and issue paths. */
export async function decode<A>(schema: Schema<A>, input: unknown): Promise<Decoded<A>> {
  try {
    const result = await schema["~standard"].validate(input)
    return result.issues
      ? { _tag: "invalid", issues: result.issues }
      : { _tag: "ok", value: result.value }
  } catch (cause) {
    return { _tag: "schemaError", cause }
  }
}

type TooLarge = { readonly _tag: "tooLarge"; readonly maxBytes: number }

export type Saved =
  | Ok<string>
  | Invalid
  | TooLarge
  | { readonly _tag: "encodeError"; readonly cause: unknown }

export type Restored<S> =
  | Ok<S>
  | Invalid
  | TooLarge
  | { readonly _tag: "invalidJSON"; readonly cause: unknown }
  | { readonly _tag: "invalidSnapshot" }
  | { readonly _tag: "wrongVersion"; readonly expected: number; readonly found: number }

type Options<I> = {
  /** Non-negative integer. Defaults to 1. */
  readonly version?: number
  /** One schema per accepted older version. Each returns the current schema's input. */
  readonly migrate?: Readonly<Record<number, Schema<I>>>
  /** UTF-8 bytes for the whole envelope. Defaults to 1 MiB. */
  readonly maxBytes?: number
}

type Encoder<S, I> = { readonly encode: (state: S) => I }

type CanSaveDirectly<S, I> = [S] extends [I] ? true : false
type SnapshotArgs<S, I> =
  CanSaveDirectly<S, I> extends true
    ? [options?: Options<I> & Partial<Encoder<S, I>>]
    : [options: Options<I> & Encoder<S, I>]

export interface Snapshot<S> {
  readonly save: (state: S) => Promise<Saved>
  readonly restore: (text: unknown) => Promise<Restored<S>>
}

function isVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function isEnvelope(value: unknown): value is { readonly version: number; readonly state: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, "state") &&
    Object.hasOwn(value, "version") &&
    "version" in value &&
    isVersion(value.version)
  )
}

// Reject values JSON.stringify silently drops or changes. Rich states can supply an encoder.
function jsonField(this: object, key: string, value: unknown): unknown {
  const field = Object.getOwnPropertyDescriptor(this, key)
  if (!field?.enumerable || !("value" in field) || !Object.is(field.value, value)) {
    throw new TypeError(`Field "${key}" must be a plain data property. Supply an encode function.`)
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value)
    const keys = Reflect.ownKeys(value)
    if (Array.isArray(value)) {
      // The one non-index own property is length. The replacer visits holes too.
      if (keys.length === value.length + 1) return value
    } else if (
      (prototype === null || prototype === Object.prototype) &&
      keys.length === Object.keys(value).length
    )
      return value
  }
  throw new TypeError(`Cannot save field "${key}" as JSON. Supply an encode function.`)
}

/** Construct a storage-independent, versioned JSON codec. Creation rejects invalid configuration. */
export function snapshot<S extends Tagged, I>(
  schema: Schema<S, I>,
  ...args: SnapshotArgs<NoInfer<S>, NoInfer<I>>
): Snapshot<S> {
  const { version = 1, maxBytes = 1_048_576, migrate = {}, encode } = args[0] ?? {}
  if (!isVersion(version)) throw new RangeError("version must be a non-negative safe integer")
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError("maxBytes must be a positive safe integer")
  const migrations = new Map<number, Schema<I>>()
  for (const [key, migration] of Object.entries(migrate)) {
    const from = Number(key)
    if (!isVersion(from) || from >= version || String(from) !== key) {
      throw new RangeError(`Migration version "${key}" must be an integer between 0 and ${version - 1}`)
    }
    migrations.set(from, migration)
  }

  const tooLarge: TooLarge = { _tag: "tooLarge", maxBytes }
  const exceedsLimit = (text: string) =>
    text.length > maxBytes ||
    (text.length * 3 > maxBytes && new TextEncoder().encode(text).length > maxBytes)

  return {
    async save(state) {
      try {
        const text = JSON.stringify({ version, state: encode ? encode(state) : state }, jsonField)
        if (exceedsLimit(text)) return tooLarge
        // Check the bytes we will actually write, before committing them to storage.
        const wire: unknown = JSON.parse(text)
        if (!isEnvelope(wire)) throw new TypeError("Invalid snapshot envelope")
        const checked = await decode(schema, wire.state)
        return checked._tag === "ok" ? { _tag: "ok", value: text } : checked
      } catch (cause) {
        return { _tag: "encodeError", cause }
      }
    },
    async restore(text) {
      if (typeof text !== "string") return { _tag: "invalidSnapshot" }
      if (exceedsLimit(text)) return tooLarge
      let wire: unknown
      try {
        wire = JSON.parse(text)
      } catch (cause) {
        return { _tag: "invalidJSON", cause }
      }
      if (!isEnvelope(wire)) return { _tag: "invalidSnapshot" }
      if (wire.version === version) return decode(schema, wire.state)
      const migration = migrations.get(wire.version)
      if (!migration) return { _tag: "wrongVersion", expected: version, found: wire.version }
      const result = await decode(migration, wire.state)
      return result._tag === "ok" ? decode(schema, result.value) : result
    },
  }
}
