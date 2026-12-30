/** @jsxImportSource @understudy-build/fsm/dom */
import type { QueryClient } from "@tanstack/query-core"
import * as f from "@understudy-build/fsm"
import { actor, machine } from "@understudy-build/fsm/dom"
import { query } from "@understudy-build/fsm/query"

import { drafts } from "./auto-save.js"
import { DraftForm } from "./draft-form.js"
import { SavedDocument } from "./draft-preview.js"

export type Store = {
  readonly account: string
  read(id: string, signal: AbortSignal): Promise<string>
  write(id: string, options: { text: string; signal: AbortSignal }): Promise<void>
}

type Props = { id: string }

export function documents({ client, store }: { client: QueryClient; store: Store }) {
  function file(id: string) {
    const queryKey = ["draft", store.account, id] as const
    const read = {
      queryKey,
      staleTime: 30_000,
      queryFn: ({ signal }: { signal: AbortSignal }) => store.read(id, signal),
    }
    const save: f.TaskOf<typeof drafts, "save"> = async (text, { signal }) => {
      await store.write(id, { text, signal })
      signal.throwIfAborted()
      client.setQueryData(queryKey, text)
      void client.invalidateQueries({ queryKey, exact: true })
    }
    return { read, save }
  }

  function Editor({ id }: Props) {
    return <Draft key={id} id={id} />
  }

  function Draft({ id }: Props) {
    const doc = file(id)
    const view = machine(drafts, { tasks: { save: doc.save } })
    return <Fields view={view} read={doc.read} />
  }

  type FieldsProps = { view: f.ViewOf<typeof drafts>; read: ReturnType<typeof file>["read"] }

  function Fields({ view, read }: FieldsProps) {
    const saved = query(client, read)
    const draft = view.match({
      idle: () => undefined,
      saved: () => undefined,
      editing: ({ data }) => data.draft,
      saving: ({ data }) => data.queued ?? data.current,
      failed: ({ data }) => data.draft,
    })
    const text = draft ?? saved.data
    const status = view.match({
      idle: () => "Saved",
      saved: () => "Saved",
      editing: () => "Unsaved changes",
      saving: ({ data }) => (data.queued === undefined ? "Saving…" : "Saving… New edit queued"),
      failed: () => "Save failed",
    })
    const { edit, retry } = view.send
    return (
      <section aria-label="Editor">
        {saved.isPending && <p>Loading document…</p>}
        {saved.isError && <button onClick={() => void saved.refetch()}>Retry load</button>}
        {text !== undefined && (
          <DraftForm text={text} status={status} onEdit={edit} onRetry={retry} />
        )}
      </section>
    )
  }

  function Preview({ id }: Props) {
    return <SavedDocument client={client} read={file(id).read} />
  }

  // Open once outside rendering when navigation must preserve the draft.
  function open(id: string) {
    const doc = file(id)
    const session = f.actor(drafts, { tasks: { save: doc.save } })
    function Editor() {
      const view = actor(session)
      return <Fields view={view} read={doc.read} />
    }
    return { Editor, close: session.stop }
  }

  return { Editor, Preview, open }
}
