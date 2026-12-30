/** @jsxImportSource @understudy-build/fsm/dom */
import { source, type Source } from "@understudy-build/fsm/dom"

export function reports({ status }: { status: Source<string> }) {
  return function Reports() {
    const current = source(status)
    return <output aria-label="Delivery report">{current}</output>
  }
}
