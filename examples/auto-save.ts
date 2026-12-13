import { actor, after, machine, skip, stay, task, to, state, type Clock } from "../src/index.js"

const draft = state({ draft: "string" })
const writing = state({ current: "string", "queued?": "string" })
const save = draft.to("saving", ({ draft }) => ({ current: draft }))

export const drafts = machine("idle", {
  idle: { edit: "editing" },
  editing: draft({ edit: "editing", [after]: [1_500, save] }),
  saving: (on) =>
    on(writing, {
      edit: stay(({ current }, { draft }) => ({ current, queued: draft })),
      [task]: {
        onUnsubscribe: "finish",
        done: [
          to("saving", ({ queued }) => (queued === undefined ? skip : { current: queued })),
          "idle",
        ],
        fail: to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
      },
    }),
  failed: draft({ edit: "editing", retry: save }),
})

type Save = (draft: string, signal: AbortSignal) => Promise<void>

export function autoSave(save: Save, options: { clock?: Clock; onStep?: () => void } = {}) {
  return actor(drafts, {
    ...options,
    work: { saving: ({ current }, { signal }) => save(current, signal) },
  })
}
