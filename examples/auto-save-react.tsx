import { match, type ActorOf, type ViewOf } from "../src/index.js"
import { useActor, useMachine } from "../src/react.js"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"

// Closing this editor cancels the request and discards queued edits.
export function DraftEditor({ id, initialText }: { id: string; initialText: string }) {
  const view = useMachine(drafts, { key: id, work: draftWork(id) })
  return <DraftForm key={id} initialText={initialText} {...view} />
}

// The document owns this actor. A later mount can rejoin a pending or failed save.
type Shared = { session: ActorOf<typeof drafts>; initialText: string }

export function SharedDraftEditor({ session, initialText }: Shared) {
  const view = useActor(session)
  return <DraftForm initialText={initialText} {...view} />
}

function DraftForm({ state, actions, initialText }: ViewOf<typeof drafts> & { initialText: string }) {
  const { edit, retry } = actions
  const { text, status } = match(state, {
    idle: () => ({ text: initialText, status: "Saved" }),
    editing: ({ draft }) => ({ text: draft, status: "Unsaved changes" }),
    saving: ({ current, queued }) => ({
      text: queued ?? current,
      status: queued === undefined ? "Saving…" : "Saving… New edit queued",
    }),
    failed: ({ draft }) => ({ text: draft, status: "Save failed" }),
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
