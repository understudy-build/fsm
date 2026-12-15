import { row, type State } from "./author.js"
import { invalid } from "./model.js"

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

/** A Standard Schema rejected the proposed fields before a transition committed. */
export class ValidationError extends TypeError {
  readonly _tag = "ValidationError"
  override readonly name = "ValidationError"
  declare readonly issues: readonly Issue[]

  constructor(issues: readonly Issue[]) {
    super(issues[0]?.message ?? "Invalid state fields")
    this.issues = issues
  }
}

// Some validators describe an empty object as Record<string, never>. Adding
// a machine tag to that index signature would make the state impossible.
type Named<T> = { [K in keyof T as string extends K ? never : K]: T[K] }
type SchemaFields<T> = T extends Record<string, never> ? Named<T> : T
type InvalidFields<T> = T extends readonly unknown[] | ((...args: never[]) => unknown)
  ? T
  : "_tag" extends keyof Named<T>
    ? T
    : string extends keyof T
      ? unknown extends T[string]
        ? never
        : T
      : never
type FieldsOnly<T> = [InvalidFields<T>] extends [never] ? unknown : never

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

/** Bare transitions take the schema input. State readers see its parsed output. */
export function schema<I extends object, S extends object>(
  fields: Schema<S, I> & FieldsOnly<SchemaFields<I> | SchemaFields<S>>,
): State<SchemaFields<S>, SchemaFields<I>>
export function schema({ "~standard": standard }: Schema<object>): unknown {
  if (standard.version !== 1) invalid("Expected Standard Schema v1")
  return row({
    project: ({ _tag, ...payload }) => payload,
    parse(fields, previous) {
      const result = standard.validate(fields)
      if ("then" in result) {
        // The running validator may reject after the synchronous caller has already failed.
        void Promise.resolve(result).catch(() => {})
        invalid("State schemas must validate synchronously. Use decode for async validation.")
      }
      if (result.issues) throw new ValidationError(result.issues)
      const value = result.value
      // State is built by spreading fields. Spreading a class instance would silently lose its methods.
      // Plain records can come from another realm with its own Object.prototype.
      const prototype = value && Object.getPrototypeOf(value)
      if (!value || (prototype && Object.getPrototypeOf(prototype)) || "_tag" in value)
        invalid("Expected plain state fields without _tag")
      // Object spread copies only enumerable own keys, including symbols.
      let shared: Record<PropertyKey, unknown> | undefined
      for (const key of Reflect.ownKeys(value)) {
        const afterDesc = Object.getOwnPropertyDescriptor(value, key)
        if (!afterDesc?.enumerable)
          throw new ValidationError([{ message: "State fields must be enumerable", path: [key] }])
        if (previous) {
          const before = Object.getOwnPropertyDescriptor(previous, key)?.value
          if (before && typeof before === "object") {
            const after = afterDesc.value
            if (
              before !== after &&
              before === Object.getOwnPropertyDescriptor(fields, key)?.value &&
              cloned(before, after)
            ) {
              shared ??= { ...value }
              shared[key] = before
            }
          }
        }
      }
      return shared ?? value
    },
  })
}
