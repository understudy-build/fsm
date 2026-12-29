import * as f from "@understudy-build/fsm"
import { child, group } from "@understudy-build/fsm/compose"
import { useMachine } from "@understudy-build/fsm/react"
import { useState } from "react"

import { draftWork } from "./auto-save-http.js"
import { drafts } from "./auto-save.js"
import { editor, pages } from "./editor.js"

const recovery = f.machine("writing", {
  open: group(pages, { draft: child(drafts, { done: { saved: "closed" } }), close: "closed" }),
  closed: {},
})

// A recovered draft already has its text. Close the recovery screen on success.
export function useRecovery(id: string, draft: string) {
  return useMachine(recovery, {
    key: id,
    children: {
      draft: {
        initial: { state: "editing", data: { draft } },
        tasks: draftWork(id),
      },
    },
  })
}

const { open } = editor.groups

type Document = { id: string; initialText: string }

export function Editor({ id, initialText }: Document) {
  const view = useMachine(editor, {
    key: id,
    children: { draft: { tasks: draftWork(id) } },
  })
  const { draft } = view.children
  const { preview, resume, close, reopen } = view.send

  return (
    <>
      {draft && view.is(open) && (
        <Draft key={id} initialText={initialText} mode={view.state} {...draft} />
      )}
      {preview && <button onClick={() => preview()}>Preview</button>}
      {resume && <button onClick={() => resume()}>Resume writing</button>}
      {close && <button onClick={() => close()}>Close</button>}
      {reopen && <button onClick={() => reopen()}>Reopen</button>}
    </>
  )
}

type DraftProps = f.ViewOf<typeof drafts> & {
  initialText: string
  mode: (typeof open.names)[number]
}

function Draft({ state, send, initialText, mode }: DraftProps) {
  const [text, setText] = useState(initialText)
  const { edit, retry } = send
  return (
    <>
      {mode === "preview" ? (
        <article aria-label="Preview">{text}</article>
      ) : (
        <textarea
          aria-label="Draft"
          value={text}
          onChange={({ currentTarget: { value } }) => {
            setText(value)
            edit({ draft: value })
          }}
        />
      )}
      <output>{state}</output>
      {retry && <button onClick={() => retry()}>Retry</button>}
    </>
  )
}
