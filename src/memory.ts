/** The groups whose last leaf a compiled chart remembers. */
export const historyModels = new WeakMap<object, readonly string[]>()
export const resume = Symbol("history")
