import type { Shape } from "./author.js"
import type { DataType } from "./data.js"
import { shape } from "./edge.js"
import type { Report } from "./lifetime.js"
import { fault, invalid, plain } from "./model.js"

/** Standard Schema validation issue, including the path supplied by the validator. */
export type Issue = {
  readonly message: string
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined
}

type Validation<A> =
  | { readonly value: A; readonly issues?: undefined }
  | { readonly issues: readonly Issue[] }

export type Schema<A, I = unknown> = {
  readonly "~standard": {
    readonly version: 1
    readonly types?: { readonly input: I; readonly output: A } | undefined
    readonly validate: (input: unknown) => Validation<A> | Promise<Validation<A>>
  }
}

/** A transition that could not enter the named state. */
export type Invalid<K extends string = string> = {
  readonly type: "invalid"
  readonly state: K
  readonly issues: readonly Issue[]
}

/** A service, timer or child supplied invalid data to a state schema. */
export class ValidationError extends TypeError {
  override readonly name = "ValidationError"
  declare readonly issues: readonly Issue[]

  constructor(issues: readonly Issue[]) {
    super(issues[0]?.message ?? "Invalid state data")
    this.issues = issues
  }
}

// A schema can clone nested records on every parse. Only share an unchanged
// reference supplied by a stay, and only after checking the parsed result.
// Accessors, custom prototypes and cycles keep the validator's own output.
function cloned(input: unknown, output: unknown) {
  const seen = new WeakSet()
  function same(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true
    if (!a || !b || typeof a !== "object" || typeof b !== "object" || seen.has(a)) return false
    const prototype = Object.getPrototypeOf(a)
    if (
      prototype !== Object.getPrototypeOf(b) ||
      (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null)
    )
      return false
    seen.add(a)
    const keys = Reflect.ownKeys(a)
    const parsed = Reflect.ownKeys(b)
    return (
      keys.length === parsed.length &&
      keys.every((key, index) => {
        if (key !== parsed[index]) return false
        const left = Object.getOwnPropertyDescriptor(a, key)!
        const right = Object.getOwnPropertyDescriptor(b, key)!
        return (
          "value" in left &&
          "value" in right &&
          left.enumerable === right.enumerable &&
          left.writable === right.writable &&
          left.configurable === right.configurable &&
          same(left.value, right.value)
        )
      })
    )
  }
  return same(input, output)
}

/**
 * Bare transitions take the schema input. State readers see its parsed output.
 * Issues refuse the transition with Invalid<K> and leave the current visit intact.
 */
export function schema<I, S>(validator: Schema<S, I>): DataType<S, I>
export function schema(validator: Schema<unknown>): unknown {
  const standard = validator["~standard"]
  if (standard.version !== 1) invalid("Expected Standard Schema v1")
  const rule: Shape = {
    schema: validator,
    parse(step, source) {
      const { data } = step
      const result = standard.validate(data)
      if ("then" in result) {
        // The running validator may reject after the synchronous caller has already failed.
        void Promise.resolve(result).catch(() => {})
        invalid("State schemas must validate synchronously. Use decode for async validation.")
      }
      if (result.issues) {
        const { issues } = result
        const reason: Invalid = { type: "invalid", state: step.state, issues }
        return Object.defineProperty({ status: "refused" as const, reason }, fault, {
          value: (report: Report) => report(new ValidationError(issues), { routed: true }),
        })
      }
      const value = share(result.value, {
        data,
        previous: step.kind === "stay" ? source.data : undefined,
      })
      if (value === undefined) delete step.data
      else step.data = value
      return step
    },
  }
  return Object.assign((value: unknown) => value, { [shape]: rule })
}

/** Keep the references that a stay passed on unchanged, for the whole value or for each field. */
function share(value: unknown, { data, previous }: { data: unknown; previous: unknown }) {
  if (previous === data && cloned(previous, value)) return previous
  if (!plain(value) || !plain(previous) || !plain(data)) return value
  let shared: Record<PropertyKey, unknown> | undefined
  for (const key of Reflect.ownKeys(value)) {
    // A copy would lose this field.
    if (!Object.getOwnPropertyDescriptor(value, key)!.enumerable) return value
    const read = (from: object) => Object.getOwnPropertyDescriptor(from, key)?.value
    const before: unknown = read(previous)
    const after: unknown = read(value)
    if (
      before &&
      typeof before === "object" &&
      before !== after &&
      before === read(data) &&
      cloned(before, after)
    ) {
      shared ??= { ...value }
      shared[key] = before
    }
  }
  return shared ?? value
}
