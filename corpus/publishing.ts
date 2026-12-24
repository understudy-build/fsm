import { suite } from "./suite.js"

export const { cases, examples } = suite()

type CampaignAction = "create" | "edit" | "duplicate" | "delete" | "variant"
cases("publishing/campaign", {
  initial: {
    stored: null as string | null,
    headline: "",
    action: null as CampaignAction | null,
    footer: null as "update" | "create" | null,
  },
  steps: {
    stored(s, headline: string) {
      s.stored = headline
      if (!s.action) s.headline = headline
    },
    edit(s, text: string) {
      s.headline = text
    },
    submit(s) {
      if (s.footer) return
      s.action = s.stored === null ? "create" : "edit"
      return { _tag: s.action, headline: s.headline }
    },
    command(s, action: "duplicate" | "delete" | "variant") {
      s.action = action
      return { _tag: action }
    },
    settle(s, ok: boolean) {
      if (!ok && (s.action === "duplicate" || s.action === "delete")) return
      s.action = null
      if (s.stored !== null) s.headline = s.stored
    },
  },
}).runs(({ stored, edit, submit, command, settle }) => ({
  Create: [
    [
      edit("A"),
      submit(),
      submit(),
      {
        $outputs: [
          { _tag: "create", headline: "A" },
          { _tag: "create", headline: "A" },
        ],
      },
    ],
  ],
  Update: [
    [
      stored("A"),
      edit("B"),
      submit(),
      { action: "edit", footer: null, $outputs: [{ _tag: "edit", headline: "B" }] },
    ],
    [settle(false), { action: null, headline: "A" }],
  ],
  Copy: [
    [
      stored("A"),
      command("duplicate"),
      settle(false),
      stored("B"),
      { action: "duplicate", headline: "A", stored: "B" },
    ],
  ],
  Variant: [
    [stored("A"), command("variant"), settle(false), stored("B"), { action: null, headline: "B" }],
  ],
}))

type Patch = { _tag: "patch"; kind: "draft" | "publish"; text: string }
const patch = (kind: Patch["kind"], text: string): Patch => ({ _tag: "patch", kind, text })
cases("publishing/form", {
  initial: {
    server: "old",
    local: "A",
    dirty: true,
    confirm: true,
    disclosure: true,
    saving: false,
    publishing: "idle" as "idle" | "patch" | "activate",
    active: null as string | null,
    patches: [] as Patch[],
    error: null as "invalid" | "disclosure" | "publish" | null,
  },
  steps: {
    edit(s, text: string) {
      s.local = text
      s.dirty = true
    },
    draft(s) {
      s.saving = true
      s.error = null
      const request = patch("draft", s.local)
      s.patches.push(request)
      return request
    },
    publish(s, valid: boolean) {
      if (!s.disclosure) {
        s.error = "disclosure"
        return
      }
      if (!s.dirty) {
        s.publishing = "activate"
        return { _tag: "activate" }
      }
      if (!valid) {
        s.error = "invalid"
        return
      }
      s.publishing = "patch"
      const request = patch("publish", s.local)
      s.patches.push(request)
      return request
    },
    accept(s, kind: Patch["kind"]) {
      const index = s.patches.findIndex((request) => request.kind === kind)
      if (index < 0) return
      s.server = s.patches.splice(index, 1)[0]!.text
      if (kind === "draft") {
        s.local = s.server
        s.dirty = false
        s.saving = false
        return { _tag: "saved" }
      }
      s.publishing = "activate"
      return { _tag: "activate" }
    },
    activate(s, status: number) {
      if (s.publishing !== "activate") return
      s.publishing = "idle"
      if (status >= 400) {
        s.error = status === 422 ? "disclosure" : "publish"
        return
      }
      s.active = s.local = s.server
      s.dirty = s.confirm = false
    },
  },
}).runs(({ edit, draft, publish, accept, activate }) => ({
  Happy: [
    [
      publish(true),
      { publishing: "patch", $outputs: [patch("publish", "A")] },
      accept("publish"),
      { publishing: "activate", $outputs: [{ _tag: "activate" }] },
    ],
    [activate(200), { local: "A", active: "A", dirty: false, confirm: false }],
  ],
  Race: [
    [draft(), edit("B"), publish(true), { patches: [patch("draft", "A"), patch("publish", "B")] }],
    [
      accept("publish"),
      accept("draft"),
      activate(200),
      { active: "A", local: "A", $outputs: [{ _tag: "activate" }, { _tag: "saved" }] },
    ],
  ],
  Invalid: [[publish(false), { publishing: "idle", error: "invalid", $outputs: [] }]],
  Disclosure: [
    [
      publish(true),
      accept("publish"),
      activate(422),
      { publishing: "idle", error: "disclosure", active: null },
    ],
  ],
}))

type Findings = { errors: number; warnings: number }
cases("publishing/schedule", {
  initial: {
    result: null as Findings | null,
    checking: false,
    confirming: false,
    dismissed: false,
    commits: 0,
  },
  steps: {
    open(s) {
      s.confirming = s.dismissed = false
      s.checking = true
    },
    dismiss(s) {
      s.dismissed = true
    },
    back(s) {
      s.confirming = false
    },
    checked(s, result: Findings) {
      s.result = result
      s.checking = false
    },
    send(s) {
      const errors = !!s.result?.errors
      if (errors && !s.confirming) {
        s.confirming = true
        return
      }
      s.commits++
      return [
        ...(s.result ? [{ _tag: "log", ...s.result, override: errors }] : []),
        { _tag: "send" },
      ]
    },
  },
}).runs(({ open, checked, send }) => {
  const errors = { errors: 2, warnings: 0 }
  const warnings = { errors: 0, warnings: 2 }
  return {
    Known: [
      [open(), checked(errors), send(), { confirming: true, commits: 0, $outputs: [] }],
      [
        send(),
        { commits: 1, $outputs: [{ _tag: "log", ...errors, override: true }, { _tag: "send" }] },
      ],
    ],
    Unknown: [
      [open(), send(), { checking: true, $outputs: [{ _tag: "send" }] }],
      [checked(errors), { result: errors, commits: 1, confirming: false, $outputs: [] }],
    ],
    Warnings: [
      [
        open(),
        checked(warnings),
        send(),
        { commits: 1, $outputs: [{ _tag: "log", ...warnings, override: false }, { _tag: "send" }] },
      ],
    ],
  }
})

type Campaign = { id?: string; headline: string; language: string }
const built = (headline: string) => ({ headline, language: "en" })
cases("publishing/template", {
  initial: {
    form: null as Campaign | null,
    loading: false,
    active: [] as number[],
    sequence: 0,
  },
  steps: {
    refresh(s, match?: Campaign) {
      if (match) s.form = match
      s.loading = true
      const id = ++s.sequence
      s.active.push(id)
      return { _tag: "build", id }
    },
    finish(s, { id, headline }: { id: number; headline: string | null }) {
      if (!s.active.includes(id)) return
      s.active = s.active.filter((x) => x !== id)
      if (headline === null) return [{ _tag: "report" }, { _tag: "notice" }]
      s.form = built(headline)
      s.loading = false
      return
    },
    edit(s, headline: string) {
      if (s.form) s.form.headline = headline
    },
    save(s) {
      return { _tag: s.form?.id ? "update" : "create", form: s.form }
    },
  },
}).runs(({ refresh, finish, edit, save }) => {
  const first = finish({ id: 1, headline: "A" })
  const existing = { ...built("old"), id: "X" }
  return {
    Existing: [
      [refresh(existing), { form: existing }, first, { form: built("A"), loading: false }],
      [save(), { $outputs: [{ _tag: "create", form: built("A") }] }],
    ],
    Edit: [
      [
        refresh(),
        first,
        edit("edited"),
        refresh(),
        { form: built("edited"), loading: true, active: [2] },
      ],
      [finish({ id: 2, headline: "B" }), { form: built("B") }],
    ],
    Order: [[refresh(), refresh(), finish({ id: 2, headline: "B" }), first, { form: built("A") }]],
    Failure: [
      [
        refresh(),
        finish({ id: 1, headline: null }),
        {
          loading: true,
          $outputs: [{ _tag: "build", id: 1 }, { _tag: "report" }, { _tag: "notice" }],
        },
      ],
    ],
  }
})

type Upsert = { kind: "save" | "publish"; id: string; fresh: boolean }
cases("publishing/workflow", {
  initial: {
    id: "graph",
    fresh: true,
    writes: [] as Upsert[],
    links: [] as string[],
    cache: [] as string[],
  },
  steps: {
    existing(s, id: string) {
      s.fresh = false
      s.id = id
    },
    start(s, kind: Upsert["kind"]) {
      if (s.writes.some((w) => w.kind === kind)) return
      s.writes.push({ id: s.id, kind, fresh: s.fresh })
      return { _tag: "upsert", kind, id: s.id }
    },
    settle(s, { kind, result }: { kind: Upsert["kind"]; result: "ok" | "invalid" | "failure" }) {
      const index = s.writes.findIndex((w) => w.kind === kind)
      if (index === -1) return
      const { id, fresh } = s.writes.splice(index, 1)[0]!
      if (result !== "ok") return { _tag: "notify", reason: result }
      if (!fresh) return [{ _tag: "refresh" }, { _tag: "callback", kind }]
      s.links.push(kind)
      return { _tag: "attach", id }
    },
    attached(s, ok: boolean) {
      const kind = s.links.shift()
      if (!kind) return
      if (!ok) return { _tag: "notify", reason: "failure" }
      s.cache.push(s.id)
      s.fresh = false
      return [
        { _tag: "callback", kind },
        { _tag: "navigate", id: s.id },
      ]
    },
  },
}).runs(({ existing, start, settle, attached }) => {
  const id = "graph"
  const upsert = (kind: Upsert["kind"]) => ({ _tag: "upsert" as const, kind, id })
  const attach = { _tag: "attach" as const, id }
  const navigate = { _tag: "navigate" as const, id }
  return {
    New: [
      [start("save"), start("publish"), { $outputs: [upsert("save"), upsert("publish")] }],
      [
        settle({ kind: "save", result: "ok" }),
        settle({ kind: "publish", result: "ok" }),
        attached(true),
        attached(true),
        {
          cache: [id, id],
          $outputs: [
            attach,
            attach,
            { _tag: "callback", kind: "save" },
            navigate,
            { _tag: "callback", kind: "publish" },
            navigate,
          ],
        },
      ],
    ],
    Existing: [
      [
        existing(id),
        start("publish"),
        settle({ kind: "publish", result: "ok" }),
        {
          cache: [],
          $outputs: [upsert("publish"), { _tag: "refresh" }, { _tag: "callback", kind: "publish" }],
        },
      ],
    ],
    Invalid: [
      [
        start("save"),
        settle({ kind: "save", result: "invalid" }),
        {
          writes: [],
          links: [],
          $outputs: [upsert("save"), { _tag: "notify", reason: "invalid" }],
        },
      ],
    ],
  }
})

type Change = { kind: "copy" | "link" | "unlink" | "delete"; id: string }
cases("publishing/workflow-list", {
  initial: {
    cache: ["A", "B"],
    links: ["A", "B"],
    pending: null as Change | null,
  },
  steps: {
    start(s, change: { kind: "copy" | "unlink"; id: string }) {
      if (s.pending) return
      s.pending = change
      return { _tag: change.kind, id: change.id }
    },
    settle(s, result: { ok: boolean; copy?: string }) {
      if (!s.pending || !result.ok) return
      const { kind, id } = s.pending
      switch (kind) {
        case "copy": {
          const copy = result.copy!
          s.cache.push(copy)
          s.pending = { kind: "link", id: copy }
          return [{ _tag: "reload" }, { _tag: "link", id: copy }]
        }
        case "link":
          s.links.push(id)
          s.pending = null
          return
        case "unlink":
          s.links = s.links.filter((link) => link !== id)
          s.pending = { kind: "delete", id }
          return { _tag: "delete", id }
        case "delete":
          s.cache = s.cache.filter((item) => item !== id)
          s.pending = null
          return [{ _tag: "evict", id }, { _tag: "success" }]
      }
    },
  },
}).runs(({ start, settle }) => {
  const copy = start({ kind: "copy", id: "A" })
  const other = start({ kind: "unlink", id: "B" })
  const remove = start({ kind: "unlink", id: "A" })
  const success = settle({ ok: true })
  const fail = settle({ ok: false })
  return {
    Copy: [
      [
        copy,
        fail,
        other,
        {
          cache: ["A", "B"],
          pending: { kind: "copy", id: "A" },
          $outputs: [{ _tag: "copy", id: "A" }],
        },
      ],
    ],
    Partial: [
      [
        copy,
        settle({ ok: true, copy: "X" }),
        fail,
        other,
        { cache: ["A", "B", "X"], links: ["A", "B"], pending: { kind: "link", id: "X" } },
      ],
    ],
    Remove: [
      [
        remove,
        success,
        fail,
        other,
        { links: ["B"], cache: ["A", "B"], pending: { kind: "delete", id: "A" } },
      ],
    ],
    Success: [
      [
        remove,
        success,
        success,
        {
          cache: ["B"],
          links: ["B"],
          pending: null,
          $outputs: [
            { _tag: "unlink", id: "A" },
            { _tag: "delete", id: "A" },
            { _tag: "evict", id: "A" },
            { _tag: "success" },
          ],
        },
      ],
    ],
  }
})
