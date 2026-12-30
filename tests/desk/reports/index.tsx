/** @jsxImportSource @understudy-build/fsm/dom */
import { source, type Source } from "@understudy-build/fsm/dom"

type Totals = { delivered: number; closed: number; waiting: number; failed: number }

export function reports({ summary }: { summary: Source<Totals> }) {
  function Reports() {
    const totals = source(summary)
    return (
      <section class="reports" aria-label="Activity report">
        <h3>Delivery report</h3>
        <p>This account, since opening the demo</p>
        <div class="stats">
          <div>
            <small>Pending</small>
            <output aria-label="Pending">{totals.waiting}</output>
          </div>
          <div>
            <small>Delivered</small>
            <output aria-label="Delivered">{totals.delivered}</output>
          </div>
          <div>
            <small>Failed</small>
            <output aria-label="Failed">{totals.failed}</output>
          </div>
          <div>
            <small>Tickets closed</small>
            <output aria-label="Tickets closed">{totals.closed}</output>
          </div>
        </div>
        <p>
          This route receives only a read-only summary. The outbox keeps working while the
          conversation is unmounted.
        </p>
      </section>
    )
  }
  return Reports
}
