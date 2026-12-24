import { child, group } from "../src/compose.js"
import * as f from "../src/index.js"
import { drafts } from "./auto-save.js"

export const pages = {
  writing: { preview: "preview" },
  preview: { resume: "writing" },
} as const

export const editor = f.machine("writing", {
  open: group(pages, { draft: child(drafts), close: "closed" }),
  closed: { reopen: "writing" },
})

export function openEditor(save: f.TasksOf<typeof drafts>["save"], clock?: f.Clock) {
  return f.actor(editor, {
    ...(clock && { clock }),
    children: { draft: { tasks: { save } } },
  })
}
