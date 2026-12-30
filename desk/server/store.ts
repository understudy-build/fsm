import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import * as v from "valibot"

import { Identity, Ticket } from "../domain.ts"
import { seed } from "./seed.ts"

const State = v.object({
  sessions: v.array(v.object({ token: v.string(), identity: Identity })),
  tickets: v.object({ aster: v.array(Ticket), fern: v.array(Ticket) }),
})
type State = v.InferOutput<typeof State>

export function openStore(directory: string) {
  mkdirSync(directory, { recursive: true })
  const path = join(directory, "desk.json")
  let state: State = existsSync(path)
    ? v.parse(State, JSON.parse(readFileSync(path, "utf8")))
    : { sessions: [], tickets: seed(Date.now()) }

  return {
    read: () => state,
    /** Replaces the file in one rename; a failed write leaves the state as it was. */
    write(next: State) {
      const draft = `${path}.tmp`
      writeFileSync(draft, JSON.stringify(next), { flush: true, mode: 0o600 })
      renameSync(draft, path)
      state = next
    },
  }
}
