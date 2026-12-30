/** @jsxImportSource @understudy-build/fsm/dom */
import { source } from "@understudy-build/fsm/dom"

import type { outbox } from "./outbox.js"

export function tray({ pending, undo }: Pick<ReturnType<typeof outbox>, "pending" | "undo">) {
  function Tray() {
    const jobs = source(pending)
    return (
      <aside aria-label="Account outbox" class="tray">
        <strong>Outbox</strong>
        <span class="number">{jobs.length}</span>
        {jobs.length === 0 && <span class="help">Queue a reply, then switch conversations.</span>}
        {jobs.map((job) => (
          <div class="job" key={job.id}>
            <span>#{job.id}</span>
            {job.phase === "held" ? (
              <button aria-label={`Undo reply to #${job.id}`} onClick={() => undo(job.id)}>
                Undo
              </button>
            ) : (
              <span>Sending…</span>
            )}
          </div>
        ))}
      </aside>
    )
  }
  return Tray
}
