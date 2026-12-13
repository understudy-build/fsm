import { actor, after, machine, skip, stay, task, to, type Cases, type Clock } from "../src/index.js"

type State = Cases<{
  idle: void
  editing: { draft: string }
  saving: { current: string; queued?: string }
  failed: { draft: string }
}>

type Event = Cases<{ edit: { draft: string }; retry: void }>

const edit = to("editing", (_, { draft }: { draft: string }) => ({ draft }))
const save = to("saving", ({ draft }: { draft: string }) => ({ current: draft }))

export const drafts = machine<{ state: State; event: Event }>()({
  initial: "idle",
  states: {
    idle: { edit },
    editing: { edit, [after]: [1_500, save] },
    saving: {
      edit: stay(({ current }, { draft }) => ({ current, queued: draft })),
      [task]: {
        onUnsubscribe: "finish",
        done: [
          to("saving", ({ queued }) => (queued === undefined ? skip : { current: queued })),
          "idle",
        ],
        fail: to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
      },
    },
    failed: { edit, retry: save },
  },
})

type Save = (draft: string, signal: AbortSignal) => Promise<void>

export function autoSave(save: Save, options: { clock?: Clock; onStep?: () => void } = {}) {
  return actor(drafts, {
    ...options,
    work: { saving: ({ current }, { signal }) => save(current, signal) },
  })
}
