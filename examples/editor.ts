import * as f from "../src/index.js"
import { drafts } from "./auto-save.js"

export const open = f.group(
  { writing: { preview: "preview" }, preview: { resume: "writing" } },
  { close: "closed" },
)
export const editor = f.machine("writing", {
  ...open.states,
  closed: { reopen: "writing" },
})

export function openEditor(
  tasks: f.TasksOf<typeof drafts>,
  options: { clock?: f.Clock } = {},
): { screen: f.ActorOf<typeof editor>; draft: () => f.ChildOf<typeof drafts> | undefined } {
  const draft = f.child(drafts, { tasks })
  const screen = f
    .actor(editor, { ...options, watch: f.across([{ from: open.tags, run: draft }]) })
    .start()
  return { screen, draft: () => draft.get(screen) }
}
