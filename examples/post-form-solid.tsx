/** @jsxImportSource @solidjs/web */
import * as f from "@understudy-build/fsm"
import { useMachine } from "@understudy-build/fsm/solid"
import { Show } from "solid-js"

import { post, save, submit } from "./post.js"

export function PostForm() {
  const view = useMachine(post, { tasks: { save } })

  return (
    <Show when={f.select(view(), "draft")} fallback={<output>{view().state}</output>}>
      {(draft) => (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit(draft())
          }}
        >
          <label>
            Title
            <input
              value={draft().data.title}
              onInput={(event) => draft().send.edit({ title: event.currentTarget.value })}
            />
          </label>
          <button type="submit">Save</button>
          <output>{draft().data.error}</output>
        </form>
      )}
    </Show>
  )
}
