import * as f from "@understudy-build/fsm"
import { z } from "zod"

const validTitle = z.string().trim().min(1, "Add a title")

export const post = f.machine(
  { state: "draft", data: { title: "" } },
  {
    draft: f.on(f.data<{ title: string; error?: string }>, {
      edit: f.stay(),
      submit: f.to("saving", ({ title }) => title),
    }),
    saving: f.on(f.schema(validTitle), {
      save: f.task({
        done: "saved",
        fail: f.to("draft", (title) => ({ title, error: "The post was not saved" })),
      }),
    }),
    saved: {},
  },
)

export const save: f.TaskOf<typeof post, "save"> = async (title, { signal }) => {
  const response = await fetch("/api/posts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
    signal,
  })
  if (!response.ok) throw new Error(`Save failed (HTTP ${response.status})`)
}

export async function submit(view: f.ViewOf<typeof post>, onSaved?: () => void) {
  if (view.state !== "draft") return

  const { data, send } = view
  const result = await send.submit().tasks.save
  result.match({
    done: () => onSaved?.(),
    refused: ({ reason }) => {
      send.edit({ title: data.title, error: reason.issues[0]?.message ?? "Invalid title" })
    },
    otherwise: () => {},
  })
}
