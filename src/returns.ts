import type { StoredValue } from "./author.js"
import { type DataType, data } from "./data.js"

// Only synchronous mappers make decisions. Services deliver their resolved value as data.
type Produced<V> = V extends PromiseLike<unknown> ? Awaited<V> : StoredValue<V>

/** Infer the stored data of a mapper or async service without calling it. */
export function returns<V>(_producer: (...args: never[]) => V): DataType<Produced<V>> {
  return data<Produced<V>>
}
