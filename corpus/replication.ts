import { suite } from "./suite.js"

export const { cases, examples } = suite()

type BatchOutcome = {
  succeeded: string[]
  failed: string[]
  skipped: string[]
  complete: string[]
  warning: boolean
}
type Batch = {
  source: string
  documents: string[]
  targets: string[]
  queue: string[]
  membership: Record<string, string[]>
  locked: boolean
  retrying: boolean
  online: boolean
  outcome: BatchOutcome
  cached: BatchOutcome | null
}
function empty(): BatchOutcome {
  return { succeeded: [], failed: [], skipped: [], complete: [], warning: false }
}
function batch(): Batch {
  return {
    source: "S",
    documents: [],
    targets: [],
    queue: [],
    membership: {},
    locked: false,
    retrying: false,
    online: true,
    outcome: empty(),
    cached: null,
  }
}
function advance(s: Batch) {
  while (s.queue.length && !s.online) s.outcome.failed.push(s.queue.shift()!)
  if (s.queue.length) return { _tag: "read", id: s.queue[0] }
  s.outcome.complete = s.targets.filter((target) =>
    s.documents.every((id) => s.membership[id]?.includes(target)),
  )
  s.cached = structuredClone(s.outcome)
  s.locked = false
  return { _tag: "result", outcome: s.cached }
}
function record(s: Batch, kind: "succeeded" | "failed" | "skipped") {
  const id = s.queue.shift()!
  s.outcome[kind].push(id)
  if (s.queue.length) return
  return advance(s)
}
function missing(s: Batch, id: string) {
  return s.targets.filter((target) => !s.membership[id]?.includes(target))
}
cases("replication/batch", {
  initial: batch(),
  steps: {
    sync(s, { documents, targets }: { documents: string[]; targets: string[] }) {
      if (s.cached) return { _tag: "result", outcome: s.cached }
      if (
        s.locked ||
        !documents.length ||
        !targets.length ||
        targets.some((t) => !t || t === s.source)
      )
        return
      s.locked = true
      s.documents = [...new Set(documents)]
      s.targets = [...new Set(targets)]
      s.queue = [...s.documents]
      return advance(s)
    },
    retry(s) {
      if (s.locked || !s.cached?.failed.length) return
      s.locked = s.retrying = true
      s.queue = [...s.cached.failed]
      s.outcome.failed = []
      return advance(s)
    },
    reset(s) {
      if (!s.locked) Object.assign(s, batch())
    },
    // The next document checks connectivity after the preceding one has settled.
    next(s, online: boolean) {
      s.online = online
      return advance(s)
    },
    read(s, membership: string[] | null) {
      const id = s.queue[0]
      if (!id) return
      if (!membership || !s.online) return record(s, "failed")
      s.membership[id] = membership
      const targets = missing(s, id)
      if (targets.length) return { _tag: "write", id, targets }
      if (s.retrying) return { _tag: "refresh", id }
      return record(s, "skipped")
    },
    refreshed(s, ok: boolean) {
      s.outcome.warning ||= !ok
      return record(s, "succeeded")
    },
    reply(s, membership: string[] | null) {
      const id = s.queue[0]
      if (!id) return
      if (!membership) return record(s, "failed")
      s.membership[id] = membership
      return record(s, missing(s, id).length ? "failed" : "succeeded")
    },
  },
}).runs(({ sync, retry, next, read, refreshed, reply }) => {
  const targets = ["X", "Y"]
  const submit = sync({ documents: ["A", "A", "B"], targets: ["X", "X", "Y"] })
  const begin = [submit, read([])] as const
  const completed = [...begin, reply(targets), next(true), read([]), reply(targets)] as const
  const a = { _tag: "read", id: "A" },
    b = { _tag: "read", id: "B" }
  const writeA = { _tag: "write", id: "A", targets },
    writeB = { _tag: "write", id: "B", targets }
  const partial = { ...empty(), succeeded: ["A"], failed: ["B"], complete: ["X"] }
  const full = { ...empty(), succeeded: ["A", "B"], complete: targets }
  const result = { _tag: "result", outcome: full }
  return {
    Partial: [
      [
        ...begin,
        reply(targets),
        next(true),
        read([]),
        reply(["X"]),
        { cached: partial, $outputs: [a, writeA, b, writeB, { _tag: "result", outcome: partial }] },
      ],
      [retry(), read(["X"]), { $outputs: [b, { ...writeB, targets: ["Y"] }] }],
      [reply(targets), { cached: full, locked: false }],
    ],
    "Lost reply": [
      [
        ...begin,
        reply(null),
        next(true),
        read([]),
        reply(targets),
        { cached: { ...empty(), succeeded: ["B"], failed: ["A"] } },
      ],
      [
        retry(),
        read(targets),
        refreshed(false),
        {
          cached: { ...full, succeeded: ["B", "A"], warning: true },
          $outputs: [
            a,
            { _tag: "refresh", id: "A" },
            { _tag: "result", outcome: { ...full, succeeded: ["B", "A"], warning: true } },
          ],
        },
      ],
    ],
    Duplicate: [
      [
        ...completed,
        { cached: full },
        sync({ documents: ["B"], targets: ["Y"] }),
        { cached: full, $outputs: [result] },
      ],
    ],
    Offline: [
      [
        ...begin,
        reply(targets),
        { locked: true, queue: ["B"], $outputs: [a, writeA] },
        next(false),
        {
          locked: false,
          cached: { ...partial, complete: [] },
          $outputs: [{ _tag: "result", outcome: { ...partial, complete: [] } }],
        },
      ],
    ],
  }
})

type Attempt = { document: string; selected: string[]; members: string[] }
type Scope = {
  document: string
  members: string[]
  eligible: string[]
  selected: string[]
  loaded: boolean
  attached: boolean
  lock: "idle" | "deleting" | "checking" | "refresh"
  stale: boolean
  saved: Attempt | null
  pending: Attempt | null
  confirmed: string[]
  warning: null | "unknown" | "retained"
}
function scope(document: string): Scope {
  return {
    document,
    members: [],
    eligible: [],
    selected: [],
    loaded: false,
    attached: true,
    lock: "idle",
    stale: false,
    saved: null,
    pending: null,
    confirmed: [],
    warning: null,
  }
}
function load(s: Scope, { members, blocked = [] }: { members: string[]; blocked?: string[] }) {
  s.members = members
  s.eligible = members.filter((id) => !blocked.includes(id))
  s.selected = s.loaded ? s.selected.filter((id) => s.eligible.includes(id)) : [...s.eligible]
  s.loaded = true
  s.stale = false
  if (s.saved && s.warning !== "unknown" && s.confirmed.every((id) => !members.includes(id))) {
    s.saved = null
    s.selected = []
    s.confirmed = []
  }
  s.lock = "idle"
}
function verify(s: Scope, attempt: Attempt) {
  s.lock = "checking"
  s.pending = attempt
  return attempt.selected
    .filter((id) => id !== "A")
    .map((id) => ({ _tag: "probe", document: attempt.document, id }))
}
const document = scope("one")
load(document, { members: ["A", "B", "C"] })
cases("replication/delete", {
  initial: document,
  steps: {
    select(s, ids: string[]) {
      if (!s.saved && s.lock === "idle") s.selected = s.eligible.filter((id) => ids.includes(id))
    },
    refresh(s, update: { members: string[]; blocked?: string[] }) {
      load(s, update)
    },
    remove(s) {
      if (!s.selected.length || s.lock !== "idle" || s.stale || s.saved) return
      s.pending = { document: s.document, members: s.members, selected: s.selected }
      s.lock = "deleting"
      return { _tag: "delete", ...s.pending }
    },
    written(s, result: "ok" | "conflict" | "error") {
      if (!s.pending) return
      if (result !== "ok") {
        s.stale = result === "conflict"
        s.lock = "idle"
        s.pending = null
        return { _tag: "reject", reason: result }
      }
      s.saved = s.pending
      return verify(s, s.saved)
    },
    checked(s, peers: Record<string, "found" | "missing" | "error">) {
      const attempt = s.pending
      if (!attempt) return
      s.pending = null
      const removed = attempt.selected.filter((id) => id === "A" || peers[id] === "missing")
      const uncertain = attempt.selected.some(
        (id) => id !== "A" && (peers[id] === "error" || !peers[id]),
      )
      s.warning = uncertain
        ? "unknown"
        : removed.length < attempt.selected.length
          ? "retained"
          : null
      const refresh = !uncertain && !removed.includes("A")
      s.lock = refresh ? "refresh" : "idle"
      if (attempt.document === s.document) s.confirmed = removed
      return [
        { _tag: "invalidate", document: attempt.document },
        { _tag: "committed", warning: s.warning },
        ...(refresh ? [{ _tag: "scope", document: attempt.document }] : []),
      ]
    },
    retry(s) {
      if (s.lock !== "idle") return
      if (s.saved) return verify(s, s.saved)
      s.lock = "refresh"
      return { _tag: "scope", document: s.document }
    },
    change(s, id: string) {
      const pending = s.pending
      Object.assign(s, scope(id))
      // The old retry's continuation still holds its own attempt.
      s.pending = pending
    },
    close(s) {
      s.attached = false
    },
  },
}).runs(({ select, refresh, remove, written, checked, retry, change, close }) => {
  const members = ["A", "B", "C"],
    selected = ["B"]
  const saved = { document: "one", members, selected }
  const begin = [select(selected), remove()] as const
  const uncertain = [...begin, written("ok"), checked({ B: "error" })] as const
  const request = { _tag: "delete" as const, ...saved },
    probe = { _tag: "probe" as const, document: "one", id: "B" },
    invalidate = { _tag: "invalidate" as const, document: "one" }
  const warn = { _tag: "committed" as const, warning: "unknown" as const }
  const verified = [
    probe,
    invalidate,
    { _tag: "committed" as const, warning: null },
    { _tag: "scope" as const, document: "one" },
  ]
  return {
    Selection: [
      [
        select(selected),
        refresh({ members, blocked: ["B"] }),
        remove(),
        { selected: [], eligible: ["A", "C"], $outputs: [] },
      ],
      [refresh({ members }), { selected: [], eligible: members }],
    ],
    Conflict: [
      [
        ...begin,
        written("conflict"),
        remove(),
        { stale: true, $outputs: [request, { _tag: "reject", reason: "conflict" }] },
      ],
    ],
    Uncertain: [
      [...uncertain, { warning: "unknown", saved, $outputs: [request, probe, invalidate, warn] }],
      [
        retry(),
        checked({ B: "missing" }),
        refresh({ members }),
        remove(),
        { saved, confirmed: ["B"], $outputs: verified },
      ],
      [
        retry(),
        checked({ B: "missing" }),
        refresh({ members: ["A", "C"] }),
        { saved: null, lock: "idle", selected: [], $outputs: verified },
      ],
    ],
    Late: [
      [
        ...uncertain,
        retry(),
        change("two"),
        checked({ B: "error" }),
        { document: "two", warning: "unknown", saved: null },
      ],
    ],
    Detached: [
      [
        ...begin,
        close(),
        written("ok"),
        checked({ B: "missing" }),
        { attached: false, $outputs: [request, ...verified] },
      ],
    ],
  }
})
