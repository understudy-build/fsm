import { actor, machine, stay, refuse, type Cases, type Clock } from "../src/index.js"

type Visibility = "private" | "public"
type Draft = { text: string; visibility: Visibility }
type Revision = Draft & { revision: number }
type Failure = "offline" | "denied" | "conflict" | "uncertain"
type Receipt = { _tag: "saved"; id: string } | { _tag: "failed"; reason: Failure }
type Sync = { _tag: "idle" | "waiting" | "done" } | { _tag: "failed"; reason: Failure }
type Editor = {
  id: string | null
  draft: Revision
  saved: Draft | null
  pending: Revision | null
  queue: readonly Revision[]
  sync: Sync
}
const initial: Editor = {
  id: null,
  draft: { text: "", visibility: "private", revision: 0 },
  saved: null,
  pending: null,
  queue: [],
  sync: { _tag: "idle" },
}

type Event = Cases<{
  edit: { text: string }
  visibility: { value: Visibility }
  flush: void
  reconcile: { confirmed: { id: string; saved: Draft } | null }
  due: void
  finish: { result: Receipt }
}>

function enqueue(editor: Editor, copy: Revision) {
  const prior = editor.queue.at(-1) ?? editor.saved
  return prior?.text === copy.text && prior.visibility === copy.visibility
    ? editor.queue
    : [...editor.queue, copy]
}

// A flush retains the in-flight write and replaces unstarted writes with the latest document.
function flush(editor: Editor): Editor {
  const queue = enqueue({ ...editor, queue: editor.queue.slice(0, 1) }, editor.draft)
  return { ...editor, pending: null, queue, sync: { _tag: queue.length ? "waiting" : "done" } }
}

export const documentQueue = machine<{ state: Cases<{ editing: Editor }>; event: Event }>()({
  initial: { _tag: "editing", ...initial },
  internal: ["due", "finish"],
  states: {
    editing: {
      edit: stay(({ _tag, ...editor }, { text }) => {
        if (editor.sync._tag === "failed" && editor.sync.reason === "uncertain")
          return refuse("reconcile")
        if (!text.trim()) return refuse("empty")
        const draft = { ...editor.draft, text, revision: editor.draft.revision + 1 }
        return editor.sync._tag === "waiting"
          ? flush({ ...editor, draft })
          : { ...editor, draft, pending: draft, sync: { _tag: "idle" } }
      }),
      visibility: stay(({ _tag, ...editor }, { value }) => {
        if (editor.draft.visibility === value) return editor
        const draft = { ...editor.draft, visibility: value, revision: editor.draft.revision + 1 }
        if (editor.sync._tag === "waiting") return flush({ ...editor, draft })
        return { ...editor, draft, sync: editor.sync._tag === "done" ? { _tag: "idle" } : editor.sync }
      }),
      flush: stay(({ _tag, ...editor }) => {
        if (editor.sync._tag === "failed" && editor.sync.reason === "uncertain")
          return refuse("reconcile")
        if (!editor.draft.text.trim()) return refuse("empty")
        return flush(editor)
      }),
      reconcile: stay(({ _tag, ...editor }, { confirmed }) => {
        if (editor.sync._tag !== "failed" || editor.sync.reason !== "uncertain") return editor
        return {
          ...editor,
          id: confirmed?.id ?? editor.id,
          saved: confirmed ? { ...confirmed.saved } : editor.saved,
          sync: { _tag: "idle" },
        }
      }),
      due: stay(({ _tag, ...editor }) => ({
        ...editor,
        pending: null,
        queue: editor.pending ? enqueue(editor, editor.pending) : editor.queue,
      })),
      finish: stay(({ _tag, ...editor }, { result }) => {
        const [current, ...queue] = editor.queue
        if (!current) return editor
        if (result._tag === "failed")
          return { ...editor, queue: [], pending: null, sync: { ...result } }
        return {
          ...editor,
          queue,
          id: result.id,
          saved: { text: current.text, visibility: current.visibility },
          sync: editor.sync._tag === "waiting" && !queue.length ? { _tag: "done" } : editor.sync,
        }
      }),
    },
  },
})

export type Write = (
  request: Draft & { id: string | null },
  options: { signal: AbortSignal },
) => Promise<Receipt>

/** One actor per document. The first write obtains the ID for all subsequent writes. */
export function documents(write: Write, options: { clock?: Clock } = {}) {
  return actor(documentQueue, {
    ...options,
    each: {
      keys: ({ pending }) => (pending ? [pending.revision] : []),
      run: (_, { after }) => after(2000, "due"),
    },
    work: {
      editing: {
        key: ({ queue }) => queue[0]?.revision,
        async run({ id, queue }, { signal }) {
          const head = queue[0]
          if (!head) return
          const { text, visibility } = head
          try {
            return {
              _tag: "finish",
              result: await write({ id, text, visibility }, { signal }),
            } as const
          } catch {
            // A lost response cannot tell us whether the server created the record.
            return { _tag: "finish", result: { _tag: "failed", reason: "uncertain" } } as const
          }
        },
      },
    },
  })
}
