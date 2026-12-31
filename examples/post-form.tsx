import { useMachine } from "@understudy-build/fsm/react"

import { post, save as savePost, submit } from "./post.js"

type Props = { save?: typeof savePost; onSaved?: () => void }

export function PostForm({ save = savePost, onSaved }: Props) {
  const view = useMachine(post, { tasks: { save } })
  if (view.state !== "draft") return <output>{view.state}</output>

  const { data, send } = view
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void submit(view, onSaved)
      }}
    >
      <label>
        Title
        <input
          value={data.title}
          onChange={(event) => send.edit({ title: event.currentTarget.value })}
        />
      </label>
      <button type="submit">Save</button>
      <output>{data.error}</output>
    </form>
  )
}
