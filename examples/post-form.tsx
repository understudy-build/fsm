import * as f from "@understudy-build/fsm"
import { useMachine } from "@understudy-build/fsm/react"
import type { SyntheticEvent } from "react"
import { z } from "zod"

const validTitle = z.string().trim().min(1, "Add a title")

export const post = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.on(f.data<{ title: string; error?: string }>, {
      // TypeScript infers { title: string; error?: string } for edit from draft.
      edit: f.stay(),
      submit: f.to("saving", ({ title }) => title),
    }),
    saving: f.on(f.schema(validTitle), {
      // TypeScript infers a string input from saving and a void result from saved.
      save: f.task({
        done: "saved",
        fail: f.to("draft", (title) => ({ title, error: "The post was not saved" })),
      }),
    }),
    saved: {},
  },
)

type Props = { save: f.TaskOf<typeof post, "save">; onSaved: () => void }

export function PostForm({ save, onSaved }: Props) {
  const view = useMachine(post, { tasks: { save } })
  if (view.state !== "draft") return <output>{view.state}</output>

  const { data, send } = view
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = await send.submit().tasks.save
    result.match({
      done: () => onSaved(),
      refused: ({ reason }) => {
        // TypeScript infers f.Invalid<"saving"> from the destination schema.
        send.edit({ title: data.title, error: reason.issues[0]?.message ?? "Invalid title" })
      },
      // The machine handles failed saves. The other outcomes need no UI update.
      // TypeScript narrows the remaining statuses to "failed" | "cancelled" | "stale" | "stopped".
      otherwise: () => {},
    })
  }
  return (
    <form onSubmit={(event) => void submit(event)}>
      <input
        aria-label="Title"
        value={data.title}
        onChange={(event) => send.edit({ title: event.currentTarget.value })}
      />
      <button type="submit">Save</button>
      <output>{data.error}</output>
    </form>
  )
}
