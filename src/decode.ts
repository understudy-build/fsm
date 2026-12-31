import type { Decoded } from "./codec.js"
import type { Schema } from "./schema.js"

export type { Decoded } from "./codec.js"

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
