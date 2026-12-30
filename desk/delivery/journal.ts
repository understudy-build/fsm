import * as v from "valibot"

import { type Account, type Identity, positive } from "../domain.ts"
import { Saved } from "./workflow.ts"

const Journal = v.strictObject({
  format: v.literal(1),
  tickets: v.array(v.strictObject({ id: positive, work: Saved })),
})
type Entry = v.InferOutput<typeof Journal>["tickets"][number]

export type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">

function parse(text: string) {
  try {
    return v.safeParse(Journal, JSON.parse(text))
  } catch {
    return { success: false } as const
  }
}

/** One record per account and identity. `open` can throw when the browser blocks storage. */
export function journal(
  open: () => Storage,
  { account, identity }: { account: Account; identity: Identity },
) {
  const key = `relay:delivery:${account}:${identity}`
  const aside = key + ":unreadable"
  return {
    load(): { status: "saved" | "unreadable" | "unsaved"; tickets: Entry[] } {
      try {
        const storage = open()
        const text = storage.getItem(key)
        if (text === null) return { status: "saved", tickets: [] }
        const result = parse(text)
        if (result.success) return { status: "saved", tickets: result.output.tickets }
        // Keep the original, which a newer release may have written, before saving over its key.
        storage.setItem(aside, text)
        storage.removeItem(key)
        return { status: "unreadable", tickets: [] }
      } catch {
        return { status: "unsaved", tickets: [] }
      }
    },
    save(tickets: Entry[]) {
      try {
        open().setItem(
          key,
          JSON.stringify({ format: 1, tickets } satisfies v.InferInput<typeof Journal>),
        )
        return true
      } catch {
        return false
      }
    },
    clear() {
      try {
        const storage = open()
        storage.removeItem(key)
        storage.removeItem(aside)
      } catch {
        // Blocked storage holds nothing to remove.
      }
    },
  }
}
