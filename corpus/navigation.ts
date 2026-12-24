import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Prompt = {
  local: boolean
  direct: boolean
  dirty: boolean
  pageSaving: boolean
  path: string | null
  attempted: boolean
  pending: null | { path: string | null }
  blocked: boolean
}
const page: Prompt = {
  local: false,
  direct: false,
  dirty: true,
  pageSaving: false,
  path: null,
  attempted: false,
  pending: null,
  blocked: true,
}
function confirm(s: Prompt, path: string | null) {
  s.local = s.direct = s.blocked = false
  if (path) return { _tag: "push" as const, path }
  return
}
cases("navigation/blocked-route", {
  initial: page,
  steps: {
    block(s, path: string) {
      if (!s.pending) s.attempted = false
      s.path = path
      s.local = true
    },
    back(s) {
      if (!s.pageSaving && !s.pending) s.local = false
    },
    direct(s) {
      s.direct = true
    },
    discard(s) {
      if (s.pageSaving || s.pending) return
      s.dirty = false
      return confirm(s, s.path)
    },
    save(s) {
      if (s.pageSaving || s.pending) return
      s.attempted = true
      s.pending = { path: s.path }
      return { _tag: "save" }
    },
    settle(s, result: false | "throw" | "ok") {
      const current = s.pending
      s.pending = null
      if (current && result === "ok") return confirm(s, current.path)
      return
    },
    external(s, saving: boolean) {
      s.pageSaving = saving
      if (!saving) s.dirty = false
      if (!s.dirty && !saving && s.local && s.path && !s.attempted) return confirm(s, s.path)
      return
    },
  },
}).runs(({ block, external, save, settle, back, direct, discard }) => {
  const pushed = [{ _tag: "push" as const, path: "A" }]
  return {
    External: [[external(true), block("A"), external(false), { blocked: false, $outputs: pushed }]],
    Rejected: [
      [
        block("A"),
        save(),
        settle(false),
        external(false),
        { local: true, pending: null, dirty: false, attempted: true, $outputs: [{ _tag: "save" }] },
      ],
    ],
    Stale: [[block("A"), back(), direct(), discard(), { blocked: false, $outputs: pushed }]],
    Redirect: [
      [
        block("A"),
        save(),
        block("B"),
        save(),
        { path: "B", pending: { path: "A" }, $outputs: [{ _tag: "save" }] },
      ],
      [settle("ok"), { $outputs: pushed }],
    ],
  }
})

type Choice = { _tag: "back" } | { _tag: "switch"; language: string }
type LocaleEditor = {
  saved: Record<string, string>
  language: string
  draft: string
  choice: Choice | null
  pending: Choice | null
}
const editor: LocaleEditor = {
  saved: { A: "old", B: "other" },
  language: "A",
  draft: "edited",
  choice: null,
  pending: null,
}
function leave(s: LocaleEditor, choice: Choice) {
  s.choice = null
  if (choice._tag === "switch") {
    s.language = choice.language
    s.draft = s.saved[s.language] ?? ""
  }
  return choice
}
cases("navigation/language", {
  initial: editor,
  steps: {
    select(s, language: string) {
      s.choice = { _tag: "switch", language }
    },
    back(s) {
      s.choice = { _tag: "back" }
    },
    cancel(s) {
      s.choice = null
    },
    discard(s) {
      if (!s.choice) return
      s.draft = s.saved[s.language] ?? ""
      return leave(s, s.choice)
    },
    save(s) {
      s.pending = s.choice
      return { _tag: "write", language: s.language, text: s.draft }
    },
    settle(s, ok: boolean) {
      const choice = s.pending
      s.pending = null
      if (!choice) return
      if (ok) s.saved[s.language] = s.draft
      return [...(ok ? [] : [{ _tag: "error" }]), leave(s, choice)]
    },
  },
}).runs(({ select, back, cancel, save, settle }) => {
  const write = { _tag: "write", language: "A", text: "edited" }
  const next = { _tag: "switch", language: "B" }
  return {
    Switch: [
      [
        select("B"),
        save(),
        settle(true),
        { saved: { A: "edited", B: "other" }, language: "B", $outputs: [write, next] },
      ],
    ],
    "Failed switch": [
      [
        select("B"),
        save(),
        settle(false),
        {
          saved: editor.saved,
          language: "B",
          draft: "other",
          $outputs: [write, { _tag: "error" }, next],
        },
      ],
    ],
    "Failed exit": [
      [back(), save(), settle(false), { $outputs: [write, { _tag: "error" }, { _tag: "back" }] }],
    ],
    Cancel: [
      [select("B"), cancel(), { choice: null, draft: "edited", language: "A", $outputs: [] }],
    ],
  }
})

type Dialog = {
  visible: boolean
  destination: string | null
  callback: string | null
  saving: boolean
  dirty: boolean
}
const dialog: Dialog = {
  visible: false,
  destination: null,
  callback: null,
  saving: false,
  dirty: true,
}
function resolve(
  s: Dialog,
  { kind, redirect }: { kind: "cancel" | "discard" | "save"; redirect: boolean },
) {
  s.visible = false
  const callback = s.callback
  s.callback = null
  return [
    ...(redirect && s.destination ? [{ _tag: "push", path: s.destination, bypass: true }] : []),
    ...(callback ? [{ _tag: "callback", callback, kind }] : []),
  ]
}
cases("navigation/leave-or-act", {
  initial: dialog,
  steps: {
    block(s, path: string) {
      s.destination = path
      s.visible = true
    },
    action(s, callback: string) {
      s.callback = callback
      s.visible = true
    },
    cancel(s) {
      return resolve(s, { kind: "cancel", redirect: false })
    },
    discard(s) {
      s.dirty = false
      return resolve(s, { kind: "discard", redirect: true })
    },
    save(s) {
      s.saving = true
      return { _tag: "write" }
    },
    settle(s, ok: boolean) {
      s.saving = false
      return resolve(s, { kind: "save", redirect: ok })
    },
  },
}).runs(({ block, action, cancel, discard, save, settle }) => {
  const push = { _tag: "push", path: "A", bypass: true }
  return {
    Route: [[block("A"), discard(), { dirty: false, $outputs: [push] }]],
    Stale: [
      [block("A"), cancel(), { visible: false, destination: "A" }],
      [
        action("test"),
        discard(),
        { $outputs: [push, { _tag: "callback", callback: "test", kind: "discard" }] },
      ],
    ],
    Failure: [
      [
        action("test"),
        save(),
        settle(false),
        {
          visible: false,
          callback: null,
          $outputs: [{ _tag: "write" }, { _tag: "callback", callback: "test", kind: "save" }],
        },
      ],
    ],
  }
})

cases("navigation/preview", {
  initial: {
    dirty: true,
    pending: false,
    prompt: false,
    available: true,
  },
  steps: {
    click(s) {
      if (!s.dirty || !s.available) return { _tag: "generate" }
      if (s.pending) return
      s.pending = s.prompt = true
      return { _tag: "prompt" }
    },
    close(s, kind: "cancel" | "save" | "failure") {
      s.prompt = false
      if (kind === "cancel") s.pending = false
    },
    dirty(s, dirty: boolean) {
      s.dirty = dirty
      if (s.pending && !dirty) {
        s.pending = false
        return { _tag: "generate" }
      }
      return
    },
  },
}).runs(({ click, close, dirty }) => ({
  Save: [
    [
      click(),
      close("save"),
      { pending: true, $outputs: [{ _tag: "prompt" }] },
      dirty(false),
      { pending: false, $outputs: [{ _tag: "generate" }] },
    ],
  ],
  Cancel: [
    [click(), close("cancel"), dirty(false), { pending: false, $outputs: [{ _tag: "prompt" }] }],
  ],
  Failure: [
    [click(), close("failure"), { prompt: false, pending: true, dirty: true }],
    [click(), { pending: true, prompt: false, $outputs: [] }],
    [dirty(false), { $outputs: [{ _tag: "generate" }] }],
  ],
}))
