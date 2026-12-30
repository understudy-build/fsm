/** @jsxImportSource @understudy-build/fsm/dom */
import type { ViewOf } from "@understudy-build/fsm"

import type { drafts } from "./auto-save.js"

type Form = {
  text: string
  status: string
  onEdit: ViewOf<typeof drafts>["send"]["edit"]
  onRetry: ViewOf<typeof drafts>["send"]["retry"]
}

export function DraftForm({ text, status, onEdit, onRetry }: Form) {
  const trimmed = text.trim()
  const count = trimmed ? trimmed.split(/\s+/).length : 0
  const words = count === 1 ? "1 word" : `${count} words`
  return (
    <>
      <textarea
        aria-label="Draft"
        value={text}
        onInput={(event) => onEdit({ draft: event.currentTarget.value })}
      />
      <output aria-label="Save status">{status}</output>
      <small>{words}</small>
      {onRetry && <button onClick={onRetry}>Retry save</button>}
    </>
  )
}
