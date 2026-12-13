import * as p from "../src/index.js"
import { drafts } from "./auto-save.js"

export const open = p.group(
  { writing: { preview: "preview" }, preview: { resume: "writing" } },
  { close: "closed" },
)
export const editor = p.machine("writing", {
  ...open.states,
  closed: { reopen: "writing" },
})

export function openEditor(
  work: p.TasksOf<typeof drafts>,
  options: { clock?: p.Clock } = {},
): { screen: p.ActorOf<typeof editor>; draft: () => p.ChildOf<typeof drafts> | undefined } {
  const draft = p.child(drafts, { work })
  const screen = p.actor(editor, { ...options, watch: [{ from: open.tags, run: draft }] }).start()
  return { screen, draft: () => draft.get(screen) }
}
