import { useState } from "react"
import * as f from "../src/index.js"
import { useMachine } from "../src/react.js"
import { drafts } from "./auto-save.js"
import { draftWork } from "./auto-save-http.js"
import { editor, open, pages } from "./editor.js"

const recovery = f.machine("writing", {
  ...f.group(pages, { close: "closed" }).states,
  closed: {},
})

// A recovered draft already has its text. Close the recovery screen on success.
export function useRecovery(id: string, draft: string) {
  const save = f.slot(drafts, {
    as: "draft",
    initial: { _tag: "editing", draft },
    tasks: draftWork(id),
    done: { idle: "close" },
  })
  return useMachine(recovery, {
    key: id,
    watch: f.across([{ from: open.tags, run: save }]),
  })
}

type Document = { id: string; initialText: string }

export function Editor({ id, initialText }: Document) {
  const { state, actions, children } = useMachine(editor, {
    key: id,
    children: { draft: { tasks: draftWork(id) } },
  })
  const { preview, resume, close, reopen } = actions

  return (
    <>
      {children.draft && open.matches(state) && (
        <Draft key={id} initialText={initialText} mode={state._tag} {...children.draft} />
      )}
      {preview && <button onClick={() => preview()}>Preview</button>}
      {resume && <button onClick={() => resume()}>Resume writing</button>}
      {close && <button onClick={() => close()}>Close</button>}
      {reopen && <button onClick={() => reopen()}>Reopen</button>}
    </>
  )
}

type DraftProps = f.ViewOf<typeof drafts> & { initialText: string; mode: (typeof open.tags)[number] }

function Draft({ state, actions, initialText, mode }: DraftProps) {
  const [text, setText] = useState(initialText)
  const { edit, retry } = actions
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
      <output>{state._tag}</output>
      {retry && <button onClick={() => retry()}>Retry</button>}
    </>
  )
}
