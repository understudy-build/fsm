import * as f from "../src/index.js"
import { useMachine } from "../src/react.js"

export const post = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.state<{ title: string; error?: string }>()({
      edit: f.stay(),
      submit: [
        f.to("saving", ({ title }) => title || f.skip),
        f.stay(({ title }) => ({ title, error: "Add a title" })),
      ],
    }),
    saving: f.state<string>()({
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
  async function submit() {
    const save = await send.submit().tasks.save
    if (save.status === "done") onSaved()
  }
  return (
    <>
      <input
        aria-label="Title"
        value={data.title}
        onChange={(event) => send.edit({ title: event.currentTarget.value })}
      />
      <button onClick={submit}>Save</button>
      <output>{data.error}</output>
    </>
  )
}
