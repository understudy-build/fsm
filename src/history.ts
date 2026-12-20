import type { Tagged } from "./model.js"

export const recorded = new WeakSet<object>()
export const historyModels = new WeakMap<object, readonly string[]>()

export function withHistory<S extends Tagged>(state: S, saved?: Record<string, Tagged>): S {
  const { _history: _, ...clean } = state as S & { readonly _history?: unknown }
  if (saved && typeof saved === "object" && Object.keys(saved).length) {
    Object.defineProperty(clean, "_history", { value: saved })
    recorded.add(clean)
  }
  return clean as S
}

export function readHistory(state: Tagged): Record<string, Tagged> | undefined {
  if (!Object.hasOwn(state, "_history")) return undefined
  if (recorded.has(state))
    return (state as Tagged & { readonly _history?: Record<string, Tagged> })._history
  const desc = Object.getOwnPropertyDescriptor(state, "_history")
  // Never honor a forged non-enumerable or accessor _history property.
  if (!desc?.enumerable || !("value" in desc)) return undefined
  return desc.value as Record<string, Tagged> | undefined
}

export function normalizeHistory<S extends Tagged>(state: S): S {
  if (recorded.has(state)) return state
  const saved = readHistory(state)
  if (!saved) return state
  return withHistory(state, saved)
}
