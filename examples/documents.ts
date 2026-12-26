import * as f from "@understudy-build/fsm"

type Visibility = "private" | "public"
type Draft = { text: string; visibility: Visibility }
type Revision = Draft & { revision: number }
type Failure = "offline" | "denied" | "conflict" | "uncertain"
type Receipt = { type: "saved"; id: string } | { type: "failed"; reason: Failure }
type Sync = { type: "idle" | "waiting" | "done" } | { type: "failed"; reason: Failure }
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
  sync: { type: "idle" },
}

function enqueue(editor: Editor, copy: Revision) {
  const prior = editor.queue.at(-1) ?? editor.saved
  return prior?.text === copy.text && prior.visibility === copy.visibility
    ? editor.queue
    : [...editor.queue, copy]
}

// A flush retains the in-flight write and replaces unstarted writes with the latest document.
function flush(editor: Editor): Editor {
  const queue = enqueue({ ...editor, queue: editor.queue.slice(0, 1) }, editor.draft)
  return { ...editor, pending: null, queue, sync: { type: queue.length ? "waiting" : "done" } }
}

export const documentQueue = f.machine(
  { state: "editing", data: initial },
  {
    editing: f.on(f.data<Editor>, {
      edit: f.stay((editor, { text }: { text: string }) => {
        if (editor.sync.type === "failed" && editor.sync.reason === "uncertain")
          return f.refuse("reconcile")
        if (!text.trim()) return f.refuse("empty")
        const draft = { ...editor.draft, text, revision: editor.draft.revision + 1 }
        return editor.sync.type === "waiting"
          ? flush({ ...editor, draft })
          : { ...editor, draft, pending: draft, sync: { type: "idle" as const } }
      }),
      visibility: f.stay((editor, { value }: { value: Visibility }) => {
        if (editor.draft.visibility === value) return editor
        const draft = { ...editor.draft, visibility: value, revision: editor.draft.revision + 1 }
        if (editor.sync.type === "waiting") return flush({ ...editor, draft })
        return {
          ...editor,
          draft,
          sync: editor.sync.type === "done" ? { type: "idle" as const } : editor.sync,
        }
      }),
      flush: f.stay((editor) => {
        if (editor.sync.type === "failed" && editor.sync.reason === "uncertain")
          return f.refuse("reconcile")
        if (!editor.draft.text.trim()) return f.refuse("empty")
        return flush(editor)
      }),
      reconcile: f.stay(
        (editor, { confirmed }: { confirmed: { id: string; saved: Draft } | null }) => {
          if (editor.sync.type !== "failed" || editor.sync.reason !== "uncertain") return editor
          return {
            ...editor,
            id: confirmed?.id ?? editor.id,
            saved: confirmed ? { ...confirmed.saved } : editor.saved,
            sync: { type: "idle" as const },
          }
        },
      ),
      due: f.after(2000, {
        when: ({ pending }) => pending !== null,
        key: ({ pending }) => pending!.revision,
        next: f.stay((editor) => ({
          ...editor,
          pending: null,
          queue: editor.pending ? enqueue(editor, editor.pending) : editor.queue,
        })),
      }),
      write: f.task(f.data<Receipt>, {
        when: ({ queue }) => queue.length > 0,
        key: ({ queue }) => queue[0]!.revision,
        done: f.stay((editor, result) => {
          const [current, ...queue] = editor.queue
          if (!current) return editor
          if (result.type === "failed")
            return { ...editor, queue: [], pending: null, sync: { ...result } }
          return {
            ...editor,
            queue,
            id: result.id,
            saved: { text: current.text, visibility: current.visibility },
            sync:
              editor.sync.type === "waiting" && !queue.length
                ? { type: "done" as const }
                : editor.sync,
          }
        }),
        fail: f.stay((editor) => ({
          ...editor,
          queue: [],
          pending: null,
          sync: { type: "failed" as const, reason: "uncertain" as const },
        })),
      }),
    }),
  },
)

export type Write = (
  request: Draft & { id: string | null },
  options: { signal: AbortSignal },
) => Promise<Receipt>

/** One actor per document. The first write obtains the ID for all subsequent writes. */
export function documents(write: Write, options: { clock?: f.Clock } = {}) {
  return f.actor(documentQueue, {
    ...(options.clock && { clock: options.clock }),
    tasks: {
      write: ({ id, queue }, { signal }) => {
        const { text, visibility } = queue[0]!
        return write({ id, text, visibility }, { signal })
      },
    },
  })
}
