import type { QueryClient } from "@tanstack/query-core"
import { query } from "@understudy-build/fsm/query"

import type { Account } from "./domain.ts"
import type { Api } from "./http.ts"
import { Icon } from "./icons.tsx"
import { inbox, link, views } from "./routes.ts"

export type ReportOptions = {
  account: Account
  client: QueryClient
  totals: Api["counts"]
}
export function report({ account, client, totals }: ReportOptions) {
  function Report() {
    const summary = query(client, totals)
    const counts = summary.data
    if (counts) {
      const total = counts.all + counts.closed
      return (
        <section class="report">
          <h1>Workload</h1>
          <p class="muted">Current conversations across the workspace</p>
          <div class="metrics">
            <div>
              <small>Active</small>
              <strong>{counts.all}</strong>
            </div>
            <div>
              <small>Closed</small>
              <strong>{counts.closed}</strong>
            </div>
            <div>
              <small>Total</small>
              <strong>{total}</strong>
            </div>
          </div>
          <h2>Active tickets by view</h2>
          <p class="muted">A ticket can appear in more than one view.</p>
          {views.slice(1, 4).map((view) => (
            <a key={view.id} data-nav="" href={link(inbox(account, view.id))}>
              <Icon name={view.icon} />
              {view.title}
              <span class="meter">
                <i style={"width:" + (100 * counts[view.id]) / Math.max(1, counts.all) + "%"} />
              </span>
              <strong>{counts[view.id]}</strong>
              <Icon name="right" />
            </a>
          ))}
        </section>
      )
    }
    if (summary.isError)
      return (
        <button class="secondary" onClick={() => void summary.refetch()}>
          Retry report
        </button>
      )
    return <p role="status">Loading totals…</p>
  }
  return Report
}
