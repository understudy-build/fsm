import * as p from "../src/index.js"

type State = p.Cases<{
  idle: void
  editing: { draft: string }
  saving: { current: string; queued?: string }
  failed: { draft: string }
}>

type Event = p.Cases<{ edit: { draft: string }; retry: void }>

const edit = p.to("editing", (_, { draft }: { draft: string }) => ({ draft }))
const save = p.to("saving", ({ draft }: { draft: string }) => ({ current: draft }))

export const drafts = p.machine<{ state: State; event: Event }>()({
  initial: "idle",
  states: {
    idle: { edit },
    editing: { edit, [p.after]: [1_500, save] },
    saving: {
      edit: p.stay(({ current }, { draft }) => ({ current, queued: draft })),
      [p.task]: {
        onUnsubscribe: "finish",
        done: [
          p.to("saving", ({ queued }) => (queued === undefined ? p.skip : { current: queued })),
          "idle",
        ],
        fail: p.to("failed", ({ current, queued }) => ({ draft: queued ?? current })),
      },
    },
    failed: { edit, retry: save },
  },
})

type Save = (draft: string, signal: AbortSignal) => Promise<void>

export function autoSave(save: Save, options: { clock?: p.Clock; onStep?: () => void } = {}) {
  return p.actor(drafts, {
    ...options,
    work: { saving: ({ current }, { signal }) => save(current, signal) },
  })
}
