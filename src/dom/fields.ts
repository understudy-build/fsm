import { lookup } from "./bind.js"

type Edit = { previous: WeakRef<object> | undefined; fields: readonly string[] }
let writes: WeakMap<object, Edit> | undefined

// Spread can discard inherited properties and invoke getters. A previous
// result of this same literal-copy transform has only enumerable data fields.
// Verify the first copy by scanning readers without inspecting user objects.
export function update<T extends object>(
  before: object,
  { fields, next }: { fields: readonly string[]; next: T },
) {
  writes ??= new WeakMap()
  const previous = writes.has(before) ? new WeakRef(before) : undefined
  writes.set(next, { previous, fields })
  return next
}

type Data = Record<string, unknown>
export function fields(read: () => Data) {
  return lookup(read, {
    method: "index",
    select: (data, name: string) => data[name],
    changes(before, next) {
      if (!before || !next) return
      const edit = writes?.get(next)
      return edit?.previous?.deref() === before ? edit.fields : undefined
    },
  })
}
