import {
  actor,
  child,
  group,
  machine,
  type ActorOf,
  type ChildOf,
  type Clock,
  type TasksOf,
} from "../src/index.js"
import { drafts } from "./auto-save.js"

export const open = group(
  { writing: { preview: "preview" }, preview: { resume: "writing" } },
  { close: "closed" },
)
export const editor = machine("writing", {
  ...open.states,
  closed: { reopen: "writing" },
})

export function openEditor(
  work: TasksOf<typeof drafts>,
  options: { clock?: Clock } = {},
): { screen: ActorOf<typeof editor>; draft: () => ChildOf<typeof drafts> | undefined } {
  const draft = child(drafts, { work })
  const screen = actor(editor, {
    ...options,
    watch: [{ from: open.tags, run: draft }],
  }).start()
  return { screen, draft: () => draft.get(screen) }
}
