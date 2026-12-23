import * as f from "../src/index.js"
import { useMachine } from "../src/react.js"
import { z } from "zod" // Valibot, ArkType, or any Standard Schema v1 library works too

// Standard Schema v1 validator: trims the title and enforces a non-empty string at runtime.
const validTitle = z.string().trim().min(1)

// Initial state carries starting data as { state, data } because draft declares data.
export const post = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.state<{ title: string; error?: string }>()({
      // f.stay() with no function replaces draft's data with the event payload.
      edit: f.stay(),
      // Branches run top to bottom. Return f.skip to fall through to the next branch.
      submit: [
        f.to("saving", ({ title }) => (title.trim() ? title : f.skip)),
        f.stay(({ title }) => ({ title, error: "Add a title" })),
      ],
    }),
    // f.schema(validator) parses and transforms data entering this state (here trimming `title`).
    // Invalid payloads throw f.ValidationError before the transition commits.
    saving: f.schema(validTitle)({
      save: f.task({
        done: "saved",
        // Failed save returns to draft with the title intact and an error message.
        fail: f.to("draft", (title) => ({ title, error: "The post was not saved" })),
      }),
    }),
    saved: {},
  },
)

type Props = { save: f.TaskOf<typeof post, "save">; onSaved: () => void }

export function PostForm({ save, onSaved }: Props) {
  // Starts on mount and stops on unmount. Inline tasks stay fresh without restarting work.
  const view = useMachine(post, { tasks: { save } })
  if (view.state !== "draft") return <output>{view.state}</output>

  // Narrowing view.state === "draft" guarantees view.data has title/error and send has edit/submit.
  const { data, send } = view
  async function submit() {
    // Wait for the save task started by this click. Never rejects; resolves with status.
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
