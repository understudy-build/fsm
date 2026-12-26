import type { Draft, Edit, Graph, Request, Response } from "./graph.js"

/** The edits of one machine. Nothing touches the disk until `write`. */
export type Desk = {
  readonly status: Response["status"] | "asking" | "away"
  readonly draft: Draft | undefined
  readonly answer: Response | undefined
  readonly edits: readonly Edit[]
  /** An answer is on its way, so what is on screen is one edit behind. */
  readonly busy: boolean
  /** What came of the last request, when the drawing does not show it. */
  readonly note: string | undefined
  /** Why the last edit was not made. */
  readonly refused: string | undefined
  /** The file has the edits, and the page does not run it yet. */
  readonly saved: boolean
  readonly ask: () => void
  readonly make: (edit: Edit) => void
  readonly undo: () => void
  readonly discard: () => void
  readonly write: () => void
  /** Choose the source, when several machines look the same. */
  readonly pick: (id: string) => void
}

export function desk(
  first: Graph,
  { url, changed, signal }: { url: string; changed: () => void; signal?: AbortSignal },
): Desk {
  let graph = first
  let edits: readonly Edit[] = []
  let picked: string | undefined
  let answer: Response | undefined
  let away = false
  let note: string | undefined
  let refused: string | undefined
  let saved = false
  let asked = 0
  let busy = false
  let pending: AbortController | undefined
  signal?.addEventListener("abort", () => pending?.abort(), { once: true })

  async function ask(write?: string) {
    if (signal?.aborted) return
    const turn = ++asked
    pending?.abort()
    const current = new AbortController()
    pending = current
    busy = true
    changed()
    const request: Request = {
      graph,
      edits,
      ...(picked !== undefined && { pick: picked }),
      ...(write !== undefined && { write }),
    }
    const next = await post(url, { request, signal: current.signal })
    if (pending === current) pending = undefined
    // An answer to an older request would bring back edits that are gone.
    if (turn !== asked || signal?.aborted) return
    busy = false
    away = next === undefined
    answer = next
    if (next?.status === "open") {
      picked = next.id
      if (next.refused) {
        edits = edits.slice(0, next.refused.index)
        refused = next.refused.why
      } else if (next.written) {
        // The app runs the old machine until it reloads, so the file is what comes next.
        graph = next.graph
        edits = []
        saved = true
        return void ask()
      } else if (write !== undefined)
        note = `${next.file} changed on disk in the meantime. Check the new diff, then save again.`
    }
    changed()
  }
  function change(next: readonly Edit[]) {
    edits = next
    note = refused = undefined
    saved = false
    void ask()
  }
  return {
    get status() {
      return away ? "away" : (answer?.status ?? "asking")
    },
    get draft() {
      return answer?.status === "open" ? answer : undefined
    },
    get answer() {
      return answer
    },
    get edits() {
      return edits
    },
    get busy() {
      return busy
    },
    get refused() {
      return refused
    },
    get saved() {
      return saved
    },
    get note() {
      return note
    },
    ask: () => void ask(),
    make: (edit) => change([...edits, edit]),
    undo: () => change(edits.slice(0, -1)),
    discard: () => change([]),
    write() {
      if (answer?.status !== "open") return
      note = undefined
      void ask(answer.version)
    },
    pick(id) {
      picked = id
      void ask()
    },
  }
}

/** Undefined when nobody answers. */
async function post(
  url: string,
  { request, signal }: { request: Request; signal?: AbortSignal },
): Promise<Response | undefined> {
  let reply: globalThis.Response
  let text: string
  try {
    reply = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      ...(signal && { signal }),
    })
    text = await reply.text()
  } catch {
    return undefined
  }
  if (!reply.ok) return { status: "failed", why: text.slice(0, 300) }
  try {
    const answer = JSON.parse(text) as Response
    if (statuses.includes(answer.status)) return answer
  } catch {
    // Something else listens on this port.
  }
  return {
    status: "failed",
    why: `${url} answered, but it is not the editor of @understudy-build/fsm/visual.`,
  }
}
const statuses: readonly string[] = [
  "open",
  "missing",
  "several",
  "failed",
] satisfies Response["status"][]
