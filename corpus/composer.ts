import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Field = "to" | "cc" | "bcc"
type Address = { text: string; valid: boolean }
type Recipients = Record<Field, string[]>
cases("composer/addressing", {
  initial: {
    open: false,
    expanded: [] as Field[],
    sender: "A" as string | null,
    baseline: "A" as string | null,
    tracking: true,
    revealed: false,
    drafts: {} as Partial<Record<Field, Address>>,
    recipients: { to: ["first"], cc: [], bcc: [] } as Recipients,
    errors: [] as Field[],
    scheduled: false,
    internal: false,
  },
  steps: {
    menu(s) {
      s.open = true
    },
    add(s, field: "cc" | "bcc") {
      s.open = true
      s.expanded.push(field)
      return { _tag: "focus", field }
    },
    type(s, { field, ...address }: Address & { field: Field }) {
      s.drafts[field] = address
    },
    resolve(s, sender: string | null) {
      s.sender = sender
      if (!sender) return
      if (s.tracking && s.baseline && s.baseline !== sender) s.revealed = true
      s.baseline = sender
    },
    track(s, tracking: boolean) {
      s.tracking = tracking
      s.baseline = s.sender
      s.revealed = false
    },
    outside(s) {
      s.scheduled = !!s.recipients.to.length
      s.internal = false
    },
    capture(s) {
      s.internal = true
    },
    finish(s) {
      if (!s.scheduled) return
      s.scheduled = false
      if (s.internal) return
      s.errors = []
      for (const field of ["to", "cc", "bcc"] as const) {
        const draft = s.drafts[field]
        if (!draft) continue
        if (!draft.valid) {
          s.errors.push(field)
          continue
        }
        s.recipients[field].push(draft.text)
        delete s.drafts[field]
      }
      if (s.errors.length || !s.recipients.to.length) return
      s.open = s.revealed = false
      s.expanded = []
    },
  },
}).runs(({ menu, add, type, resolve, outside, capture, finish }) => ({
  Copy: [
    [
      add("cc"),
      type({ field: "cc", text: "second", valid: true }),
      outside(),
      finish(),
      {
        open: false,
        revealed: false,
        expanded: [],
        recipients: { to: ["first"], cc: ["second"], bcc: [] },
        drafts: {},
      },
    ],
  ],
  Invalid: [
    [
      add("bcc"),
      type({ field: "bcc", text: "?", valid: false }),
      outside(),
      finish(),
      { open: true, drafts: { bcc: { text: "?", valid: false } }, errors: ["bcc"] },
    ],
  ],
  Portal: [
    [menu(), outside(), { scheduled: true }, capture(), finish(), { open: true, scheduled: false }],
  ],
  Sender: [
    [resolve(null), { baseline: "A" }, resolve("B"), { revealed: true }],
    [resolve("A"), { revealed: true }],
    [outside(), finish(), { revealed: false }],
  ],
}))

cases("composer/private-reply", {
  initial: {
    text: "",
    open: true,
    sending: false,
    reply: "idle" as "idle" | "pending" | "done",
    closing: false,
  },
  steps: {
    type(s, text: string) {
      s.text = text
    },
    send(s, close: boolean) {
      if (s.sending || !s.text.trim()) return
      s.sending = true
      s.reply = "pending"
      s.closing = close
      return [{ _tag: "dispatch", text: s.text }, ...(close ? [{ _tag: "close" }] : [])]
    },
    delivered(s) {
      s.reply = "done"
      return { _tag: "notice" }
    },
    closed(s, result: "ok" | "partial" | "failure") {
      if (!s.closing) return
      s.open = s.sending = s.closing = false
      if (result === "partial") return { _tag: "refresh" }
      if (result === "ok") return { _tag: "advance" }
      return
    },
  },
}).runs(({ type, send, delivered, closed }) => {
  const action = { _tag: "dispatch" as const, text: "hello" }
  return {
    Plain: [
      [type("hello"), send(false), send(true), { open: true, sending: true, $outputs: [action] }],
      [delivered(), { open: true, sending: true, reply: "done" }],
    ],
    Close: [
      [
        type("hello"),
        send(true),
        closed("ok"),
        {
          open: false,
          sending: false,
          reply: "pending",
          $outputs: [action, { _tag: "close" }, { _tag: "advance" }],
        },
      ],
    ],
    Partial: [
      [
        type("hello"),
        send(true),
        closed("partial"),
        { open: false, sending: false, $outputs: [action, { _tag: "close" }, { _tag: "refresh" }] },
      ],
    ],
  }
})

type Channel = "public" | "note" | "new"
type Submission = { channel: Channel; close?: boolean; missing?: boolean; invalid?: boolean }
type Pending = { channel: Channel; route: string; close: boolean; draft: string }
type Composer = {
  route: string
  drafts: Record<string, string>
  mounted: boolean
  locked: boolean
  pending: null | Pending
  elsewhere: boolean
  held: null | Pending
  posted: string[]
}
const composer: Composer = {
  route: "A",
  drafts: { A: "hello" },
  mounted: true,
  locked: false,
  pending: null,
  elsewhere: false,
  held: null,
  posted: [],
}
function finish(s: Composer, callbackThrows: boolean) {
  const current = s.pending!
  s.locked = false
  const { route, draft, close } = current
  const effects = []
  if (s.drafts[route] === draft) {
    delete s.drafts[route]
    effects.push({ _tag: "remove", route })
  }
  if (s.mounted) {
    s.pending = null
    effects.push({ _tag: "sent" })
    if (callbackThrows) effects.push({ _tag: "failure", channel: current.channel })
  }
  if (!callbackThrows && close && s.route === route) effects.push({ _tag: "advance", route })
  return effects
}
cases("composer/submit", {
  initial: composer,
  steps: {
    submit(s, { channel, close = false, missing, invalid }: Submission) {
      if (s.locked || s.elsewhere) return
      const draft = s.drafts[s.route]
      if (!draft || invalid || (close && missing)) return { _tag: "failure", channel }
      s.pending = { route: s.route, channel, close, draft }
      s.locked = true
      return { _tag: "prepare", channel, draft }
    },
    route(s, route: string) {
      s.route = route
    },
    unmount(s) {
      s.mounted = false
    },
    prepared(s, hold: boolean) {
      if (!s.pending) return
      const { channel, draft } = s.pending
      if (channel === "new") return { _tag: "create", draft }
      if (!hold || channel !== "public") return { _tag: "post", channel, draft }
      s.locked = false
      if (s.held) {
        if (s.mounted) s.pending = null
        return
      }
      s.held = s.pending
      return [{ _tag: "undo" }, ...finish(s, false)]
    },
    release(s) {
      if (!s.held) return
      const { channel, draft } = s.held
      s.held = null
      return { _tag: "post", channel, draft }
    },
    posted(s, callbackThrows: boolean) {
      if (!s.pending) return
      s.posted.push(s.pending.draft)
      return [{ _tag: "notice" }, ...finish(s, callbackThrows)]
    },
    created(s, id: string) {
      s.locked = false
      s.pending = null
      s.route = id
      return { _tag: "open", id }
    },
    failed(s) {
      s.locked = false
      if (!s.mounted || !s.pending) return
      const { channel } = s.pending
      s.pending = null
      return { _tag: "failure", channel }
    },
  },
}).runs(({ submit, route, unmount, prepared, posted, created }) => {
  const note = submit({ channel: "note" })
  const prepare = (channel: Channel) => ({ _tag: "prepare" as const, channel, draft: "hello" })
  const post = { _tag: "post" as const, channel: "note" as const, draft: "hello" }
  const notice = { _tag: "notice" as const },
    remove = { _tag: "remove" as const, route: "A" },
    sent = { _tag: "sent" as const }
  const failure = { _tag: "failure" as const, channel: "note" as const }
  return {
    Invalid: [
      [
        submit({ channel: "note", close: true, missing: true }),
        { locked: false, $outputs: [failure] },
      ],
    ],
    Immediate: [
      [note, note, { locked: true, $outputs: [prepare("note")] }],
      [
        prepared(false),
        posted(true),
        {
          posted: ["hello"],
          drafts: {},
          locked: false,
          $outputs: [post, notice, remove, sent, failure],
        },
      ],
    ],
    Held: [
      [
        submit({ channel: "public", close: true }),
        prepared(true),
        {
          held: { route: "A", draft: "hello", close: true, channel: "public" },
          drafts: {},
          posted: [],
          $outputs: [
            prepare("public"),
            { _tag: "undo" },
            remove,
            sent,
            { _tag: "advance", route: "A" },
          ],
        },
      ],
    ],
    Navigate: [
      [
        submit({ channel: "note", close: true }),
        route("B"),
        prepared(false),
        posted(false),
        { drafts: {}, route: "B", $outputs: [prepare("note"), post, notice, remove, sent] },
      ],
    ],
    Detached: [
      [
        note,
        prepared(false),
        unmount(),
        posted(false),
        { drafts: {}, $outputs: [prepare("note"), post, notice, remove] },
      ],
    ],
    New: [
      [
        submit({ channel: "new" }),
        prepared(true),
        created("C"),
        {
          route: "C",
          held: null,
          $outputs: [prepare("new"), { _tag: "create", draft: "hello" }, { _tag: "open", id: "C" }],
        },
      ],
    ],
  }
})
