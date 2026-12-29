import * as f from "../src/index.js"

type State = {
  idle: void
  editing: { draft: string }
  saving: { current: string; queued?: string }
  failed: { draft: string }
  saved: { draft: string }
}

type Event = { edit: { draft: string }; retry: void }

const edit = f.to("editing", (_, { draft }: { draft: string }) => ({ draft }))
const save = f.to("saving", ({ draft }: { draft: string }) => ({ current: draft }))

export const drafts = f.machine<{ state: State; event: Event }>()({
  initial: "idle",
  states: {
    idle: { edit },
    editing: { edit, debounce: f.after(1_500, save) },
    saving: {
      edit: f.stay(({ current }, { draft }) => ({ current, queued: draft })),
      save: f.task({
        input: "current",
        onUnsubscribe: "finish",
        done: [
          f.to("saving", ({ queued }) => (queued === undefined ? f.skip : { current: queued })),
          f.to("saved", ({ current }) => ({ draft: current })),
        ],
        fail: f.to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
      }),
    },
    failed: { edit, retry: save },
    saved: { edit },
  },
})

type Save = (draft: string, signal: AbortSignal) => Promise<void>

export function autoSave(save: Save, options: { clock?: f.Clock } = {}) {
  return f.actor(drafts, {
    ...options,
    tasks: { save: (current, { signal }) => save(current, signal) },
  })
}
