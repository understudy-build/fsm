import type * as p from "../src/index.js"
import type { drafts } from "./auto-save.js"

export function draftWork(id: string): p.TasksOf<typeof drafts> {
  return {
    async saving({ current }, { signal }) {
      const response = await fetch(`/api/documents/${encodeURIComponent(id)}/draft`, {
        method: "PUT",
        body: current,
        signal,
      })
      if (!response.ok) throw new Error(`Save failed (HTTP ${response.status})`)
    },
  }
}
