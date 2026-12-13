import { row, type State } from "./author.js"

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
  readonly issues: readonly Issue[]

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

/** Bare transitions take the schema input. State readers see its parsed output. */
export function schema<I extends object, S extends object>(
  fields: Schema<S, I> & FieldsOnly<SchemaFields<I> | SchemaFields<S>>,
): State<SchemaFields<S>, SchemaFields<I>>
export function schema({ "~standard": standard }: Schema<object>): unknown {
  if (standard.version !== 1) throw new TypeError("Expected Standard Schema v1")
  return row({
    project: ({ _tag, ...payload }) => payload,
    parse(fields) {
      const result = standard.validate(fields)
      if ("then" in result) {
        // The running validator may reject after the synchronous caller has already failed.
        void Promise.resolve(result).catch(() => {})
        throw new TypeError(
          "State schemas must validate synchronously. Use decode for async validation.",
        )
      }
      if (result.issues) throw new ValidationError(result.issues)
      const value = result.value
      // State is built by spreading fields. Spreading a class instance would silently lose its methods.
      // Plain records can come from another realm with its own Object.prototype.
      const prototype = value && Object.getPrototypeOf(value)
      if (!value || (prototype && Object.getPrototypeOf(prototype)) || "_tag" in value)
        throw new TypeError("Expected plain state fields without _tag")
      // Object spread copies only enumerable own keys, including symbols.
      for (const key of Reflect.ownKeys(value)) {
        if (!Object.prototype.propertyIsEnumerable.call(value, key))
          throw new ValidationError([{ message: "State fields must be enumerable", path: [key] }])
      }
      return value
    },
  })
}
