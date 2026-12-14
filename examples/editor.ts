import * as f from "../src/index.js"
import { drafts } from "./auto-save.js"

export const pages = {
  writing: { preview: "preview" },
  preview: { resume: "writing" },
} as const
export const open = f.group(pages, {
  draft: f.child(drafts),
  close: "closed",
})

export const editor = f.machine("writing", {
  ...open.states,
  closed: { reopen: "writing" },
})

export function openEditor(save: f.TasksOf<typeof drafts>["save"], clock?: f.Clock) {
  return f
    .actor(editor, {
      ...(clock && { clock }),
      children: { draft: { tasks: { save } } },
    })
    .start()
}
