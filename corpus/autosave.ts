import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Alignment = "left" | "center" | "right"
type Brand = { alignment: Alignment; width: number; visible: boolean; logo: string }
type Change = { [K in keyof Brand]: { field: K; value: Brand[K] } }[keyof Brand]
type Preview = {
  config: Brand | null
  draft: Partial<Brand>
  mounted: boolean
  phase: "idle" | "write" | "refresh"
  current: Change | null
}
const preview: Preview = {
  config: { alignment: "left", width: 80, visible: true, logo: "A" },
  draft: {},
  mounted: true,
  phase: "idle",
  current: null,
}
function finish(s: Preview, ok: boolean) {
  s.phase = "idle"
  const change = s.current
  s.current = null
  if (!s.mounted || !change) return
  delete s.draft[change.field]
  return { _tag: ok ? "success" : "error" }
}
cases("autosave/branding", {
  initial: preview,
  steps: {
    choose(s, change: Change) {
      if (!s.config || s.phase !== "idle" || s.config[change.field] === change.value) return
      s.current = change
      s.phase = "write"
      s.draft = { ...s.draft, [change.field]: change.value }
      return { _tag: "write", ...change }
    },
    unmount(s) {
      s.mounted = false
    },
    settle(s, ok: boolean) {
      if (!ok) return finish(s, false)
      s.phase = "refresh"
      return { _tag: "refresh" }
    },
    refresh(s, patch: Partial<Brand> | null) {
      if (patch && s.config) Object.assign(s.config, patch)
      return finish(s, !!patch)
    },
  },
}).runs(({ choose, settle, refresh, unmount }) => {
  const center = { field: "alignment", value: "center" } as const
  const config: Brand = { ...preview.config!, alignment: "center" }
  const write = { _tag: "write", ...center }
  return {
    Fast: [
      [
        choose(center),
        choose({ field: "alignment", value: "right" }),
        { draft: { alignment: "center" }, $outputs: [write] },
      ],
      [settle(true), { phase: "refresh", $outputs: [{ _tag: "refresh" }] }],
      [
        refresh({ alignment: "center" }),
        { phase: "idle", draft: {}, config, $outputs: [{ _tag: "success" }] },
      ],
    ],
    Failure: [
      [
        choose(center),
        settle(false),
        { phase: "idle", draft: {}, config: preview.config, $outputs: [write, { _tag: "error" }] },
      ],
    ],
    Switch: [
      [
        choose(center),
        unmount(),
        settle(true),
        refresh({ alignment: "center" }),
        { phase: "idle", config, $outputs: [write, { _tag: "refresh" }] },
      ],
    ],
  }
})

type Metadata = { slug: string; description: string; search?: { title?: string; summary?: string } }
type Patch = Partial<Metadata>
const saved = { slug: "old", description: "original" }
cases("autosave/metadata", {
  initial: {
    document: saved as Metadata,
    patch: {} as Patch,
    now: 0,
    due: null as number | null,
    hideAt: null as number | null,
    existing: true,
    localBusy: false,
    pageBusy: false,
    writes: [] as Patch[],
    pending: [] as number[],
    errors: 0,
  },
  steps: {
    edit(s, patch: Patch) {
      if (patch.search) patch.search = { ...s.patch.search, ...patch.search }
      Object.assign(s.patch, patch)
      s.due = s.now + 1000
      s.localBusy = s.pageBusy = true
    },
    advance(s, ms: number) {
      s.now += ms
      if (s.hideAt !== null && s.hideAt <= s.now) s.hideAt = null
      if (s.due !== null && s.due <= s.now) {
        s.due = null
        if (s.existing && Object.keys(s.patch).length) {
          s.pending.push(s.writes.length)
          s.writes.push({ ...s.patch })
        }
      }
    },
    settle(s, { id, ok }: { id: number; ok: boolean }) {
      if (!s.pending.includes(id)) return
      s.pending = s.pending.filter((index) => index !== id)
      if (ok) {
        Object.assign(s.document, s.writes[id])
        s.hideAt = s.now + 4000
      } else s.errors++
      s.patch = {}
      s.localBusy = s.pageBusy = false
    },
  },
}).runs(({ edit, advance, settle }) => {
  const start = [edit({ slug: "A" }), advance(1000)] as const
  const accept = settle({ id: 0, ok: true })
  const updated = { ...saved, slug: "A" }
  return {
    Lost: [
      [
        ...start,
        edit({ description: "new" }),
        { pending: [0], writes: [{ slug: "A" }], patch: { slug: "A", description: "new" } },
      ],
      [accept, { document: updated, patch: {}, localBusy: false, pageBusy: false, hideAt: 5000 }],
      [advance(1000), { writes: [{ slug: "A" }] }],
    ],
    Race: [
      [...start, edit({ slug: "B" }), advance(1000), { pending: [0, 1] }],
      [settle({ id: 1, ok: true }), accept, { document: updated, localBusy: false, hideAt: 6000 }],
    ],
    Failure: [
      [
        ...start,
        settle({ id: 0, ok: false }),
        { errors: 1, patch: {}, document: saved, localBusy: false, pageBusy: false },
      ],
    ],
  }
})

type Write = { text: string; id: string | null; mode: "create" | "addLocale" | "updateLocale" }
type Timer = Write & { due: number; copy: string | null }
const create = (text: string): Write => ({ text, mode: "create", id: null })
cases("autosave/new-document", {
  initial: {
    now: 0,
    mode: "create" as Write["mode"],
    id: null as string | null,
    saved: null as string | null,
    timer: null as Timer | null,
    saving: false,
    pending: null as string | null,
    writes: [] as Write[],
    active: [] as number[],
    created: [] as string[],
    errors: 0,
    available: true,
  },
  steps: {
    edit(s, text: string) {
      if (!text.trim()) return
      s.saving = true
      s.timer = { due: s.now + 2000, text, mode: s.mode, id: s.id, copy: s.saved }
    },
    advance(s, ms: number) {
      s.now += ms
      if (!s.timer || s.timer.due > s.now) return
      const { text, mode, id, copy } = s.timer
      s.timer = null
      if (!s.available || text === copy) {
        s.saving = false
        return
      }
      s.pending = text
      s.active.push(s.writes.length)
      s.writes.push({ text, mode, id })
    },
    complete(s, { index, id }: { index: number; id: string | null }) {
      if (!s.active.includes(index)) return
      s.active = s.active.filter((x) => x !== index)
      if (!id) s.errors++
      else {
        if (s.writes[index]?.mode === "create") s.created.push(id)
        if (s.pending) {
          s.saved = s.pending
          s.id = id
          s.mode = "updateLocale"
        }
      }
      s.pending = null
      s.saving = false
    },
  },
}).runs(({ edit, advance, complete }) => {
  const first = [edit("A"), advance(2000)] as const
  const accept = complete({ index: 0, id: "1" })
  return {
    Overlap: [
      [...first, { writes: [create("A")], id: null }],
      [edit("B"), advance(2000), { writes: [create("A"), create("B")], pending: "B" }],
      [accept, { saved: "B", id: "1", saving: false, active: [1] }],
      [
        complete({ index: 1, id: "2" }),
        { created: ["1", "2"], id: "1", saved: "B", pending: null },
      ],
    ],
    Captured: [
      [...first, edit("B"), { timer: { ...create("B"), due: 4000, copy: null } }],
      [accept, advance(2000), { id: "1", writes: [create("A"), create("B")] }],
    ],
    Sequential: [
      [
        ...first,
        accept,
        edit("B"),
        advance(2000),
        { writes: [create("A"), { text: "B", mode: "updateLocale", id: "1" }] },
      ],
    ],
  }
})

type Snapshot = {
  text: string
  visibility: "private" | "public"
  generation: number
  scope: string
  id: string | null
}
type Editor = Snapshot & {
  readOnly: boolean
  saved: string
  timer: Snapshot | null
  active: Snapshot | null
  queue: Snapshot[]
  sync: "idle" | "waiting" | "done" | "failed"
}
const editor: Editor = {
  text: "",
  visibility: "private",
  scope: "document",
  id: "1",
  generation: 0,
  readOnly: false,
  saved: "",
  timer: null,
  active: null,
  queue: [],
  sync: "idle",
}
function capture({ text, visibility, generation, scope, id }: Editor): Snapshot {
  return { text, visibility, generation, scope, id }
}
function applicable(s: Editor, copy: Snapshot) {
  return (
    s.generation === copy.generation &&
    s.scope === copy.scope &&
    (copy.id === null || copy.id === s.id)
  )
}
function drain(s: Editor) {
  if (s.active) return
  while (s.queue.length || s.sync === "waiting") {
    const forced = s.sync === "waiting"
    if (forced && (s.readOnly || !s.text.trim())) {
      s.sync = "failed"
      return
    }
    if (forced && s.text === s.saved) {
      s.sync = "done"
      continue
    }
    const next = forced ? capture(s) : s.queue.shift()!
    if (!applicable(s, next) || s.readOnly || (!forced && next.text === s.saved)) continue
    s.active = { ...next, id: s.id }
    return { _tag: "write", id: s.id, text: next.text, visibility: next.visibility }
  }
  return
}
cases("autosave/queued-document", {
  initial: editor,
  steps: {
    edit(s, text: string) {
      s.text = text
      s.timer = capture(s)
    },
    visibility(s, value: Snapshot["visibility"]) {
      s.visibility = value
    },
    debounce(s) {
      if (s.timer && s.timer.generation === s.generation) s.queue.push(s.timer)
      s.timer = null
      return drain(s)
    },
    finish(s, reply: { ok: boolean; id?: string }) {
      const current = s.active
      if (!current) return
      s.active = null
      if (reply.ok && applicable(s, current)) {
        s.saved = current.text
        s.id = reply.id ?? s.id
      }
      if (!reply.ok && s.sync === "waiting") s.sync = "failed"
      return drain(s)
    },
    flush(s) {
      s.generation++
      s.sync = "waiting"
      return drain(s)
    },
  },
}).runs(({ edit, visibility, debounce, finish, flush }) => {
  const draft = (text: string) => ({ ...capture(editor), text })
  const accept = finish({ ok: true })
  const write = (text: string) => ({
    _tag: "write" as const,
    id: "1",
    text,
    visibility: "private" as const,
  })
  return {
    Queue: [
      [
        edit("A"),
        debounce(),
        edit("B"),
        debounce(),
        edit("C"),
        debounce(),
        { active: draft("A"), queue: [draft("B"), draft("C")], $outputs: [write("A")] },
      ],
      [
        accept,
        accept,
        accept,
        { active: null, queue: [], $outputs: ["B", "C"].map(write), saved: "C" },
      ],
    ],
    Extras: [
      [edit("A"), visibility("public"), { timer: draft("A") }],
      [debounce(), accept, { $outputs: [write("A")], visibility: "public" }],
    ],
    Flush: [
      [edit("A"), flush(), accept, { saved: "A", sync: "done", $outputs: [write("A")] }],
      [debounce(), { $outputs: [] }],
    ],
  }
})

type Toggle = { reason: string; checked: boolean }
type Feedback = {
  selected: string[]
  pending: Toggle[]
  badge: "initial" | "saving" | "saved"
  timer: null | { due: number; batch: Toggle[] }
  now: number
}
const feedback: Feedback = {
  selected: [],
  pending: [],
  badge: "initial",
  timer: null,
  now: 0,
}
function send(s: Feedback, batch: Toggle[]) {
  if (!batch.length || s.badge === "saving") return
  s.pending = []
  s.badge = "saving"
  return { _tag: "save", batch }
}
cases("autosave/reasons", {
  initial: feedback,
  steps: {
    tick(s, reason: string) {
      const checked = !s.selected.includes(reason)
      s.selected = checked ? [...s.selected, reason] : s.selected.filter((r) => r !== reason)
      s.pending = [...s.pending.filter((r) => r.reason !== reason), { reason, checked }]
      s.timer = { due: s.now + 700, batch: [...s.pending] }
    },
    advance(s, ms: number) {
      s.now += ms
      if (s.timer && s.timer.due <= s.now) {
        const { batch } = s.timer
        s.timer = null
        return send(s, batch)
      }
      return
    },
    settle(s, ok: boolean) {
      s.badge = ok ? "saved" : "initial"
      return send(s, s.pending)
    },
    refresh(s, reasons: string[]) {
      s.selected = reasons
    },
  },
}).runs(({ tick, advance, settle, refresh }) => {
  const a = [{ reason: "A", checked: true }]
  const b = [{ reason: "B", checked: true }]
  const start = [tick("A"), advance(700)] as const
  return {
    Twice: [
      [
        ...start,
        tick("B"),
        { pending: b, timer: { due: 1400, batch: b }, $outputs: [{ _tag: "save", batch: a }] },
      ],
      [settle(true), settle(true), { $outputs: [{ _tag: "save", batch: b }], pending: [] }],
      [advance(700), { $outputs: [{ _tag: "save", batch: b }] }],
    ],
    Refresh: [[...start, tick("B"), refresh(["A"]), { selected: ["A"], pending: b }]],
    Failure: [[...start, settle(false), { selected: ["A"], badge: "initial" }]],
  }
})

type Score = { key: "A" | "B"; value: number }
cases("autosave/scorecard", {
  initial: {
    server: { A: 1, B: 1 },
    local: {} as Partial<Record<Score["key"], number>>,
    latest: null as Score | null,
    writes: [] as Score[][],
    now: 0,
    due: 0,
    badge: "idle" as "idle" | "saving" | "saved",
    hideAt: 0,
  },
  steps: {
    edit(s, score: Score) {
      s.local[score.key] = score.value
      s.latest = score
      s.due = s.now + 1500
    },
    advance(s, ms: number) {
      s.now += ms
      if (s.badge === "saved" && s.now >= s.hideAt) s.badge = "idle"
      if (s.latest && s.due <= s.now) {
        s.writes.push([s.latest])
        s.latest = null
        s.badge = "saving"
      }
    },
    settle(s, ok: boolean) {
      if (ok) for (const { key, value } of s.writes.at(-1) ?? []) s.server[key] = value
      if (s.badge === "saving") {
        s.badge = "saved"
        s.hideAt = s.now + 3000
      }
    },
    reopen(s) {
      s.local = {}
      s.latest = null
      s.badge = "idle"
    },
  },
}).runs(({ edit, advance, settle, reopen }) => {
  const a = { key: "A", value: 2 } as const
  const b = { key: "B", value: 3 } as const
  return {
    Burst: [
      [edit(a), advance(300), edit(b), { local: { A: 2, B: 3 } }],
      [advance(1500), settle(true), { writes: [[b]] }],
      [reopen(), { server: { A: 1, B: 3 }, local: {} }],
    ],
    Failure: [[edit(a), advance(1500), settle(false), { badge: "saved", server: { A: 1, B: 1 } }]],
    Spaced: [
      [edit(a), advance(1500), settle(true), edit(b), advance(1500), { writes: [[a], [b]] }],
    ],
  }
})
