import type * as f from "@understudy-build/fsm"
import { useActor, useMachine } from "@understudy-build/fsm/react"

import { draftWork } from "./auto-save-http.js"
import { drafts } from "./auto-save.js"

// Closing this editor cancels the request and discards queued edits.
export function DraftEditor({ id, initialText }: { id: string; initialText: string }) {
  const view = useMachine(drafts, { key: id, tasks: draftWork(id) })
  return <DraftForm key={id} initialText={initialText} view={view} />
}

// The document owns this actor. A later mount can rejoin a pending or failed save.
type Shared = { session: f.ActorOf<typeof drafts>; initialText: string }

export function SharedDraftEditor({ session, initialText }: Shared) {
  const view = useActor(session)
  return <DraftForm initialText={initialText} view={view} />
}

type Form = { view: f.ViewOf<typeof drafts>; initialText: string }

function DraftForm({ view, initialText }: Form) {
  const { edit, retry } = view.send
  const { text, status } = view.match({
    idle: () => ({ text: initialText, status: "Saved" }),
    editing: ({ data: { draft } }) => ({ text: draft, status: "Unsaved changes" }),
    saving: ({ data: { current, queued } }) => ({
      text: queued ?? current,
      status: queued === undefined ? "Saving…" : "Saving… New edit queued",
    }),
    failed: ({ data: { draft } }) => ({ text: draft, status: "Save failed" }),
    saved: ({ data: { draft } }) => ({ text: draft, status: "Saved" }),
  })
  return (
    <>
      <textarea
        aria-label="Draft"
        defaultValue={text}
        onChange={(event) => edit({ draft: event.currentTarget.value })}
      />
      <output>{status}</output>
      {retry && (
        <button type="button" onClick={() => retry()}>
          Retry
        </button>
      )}
    </>
  )
}
