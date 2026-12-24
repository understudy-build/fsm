import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Direction = "next" | "previous"
type Lookup = { id: number; direction: Direction; cursor: number; result?: string | null }
const adjacent = {
  cursor: 1,
  requests: [] as Lookup[],
  pressed: null as Lookup | null,
  prepared: null as Lookup | null,
  expires: 0,
  following: null as Lookup | null,
  retry: false,
  prefetched: [] as string[],
  route: "current",
  notice: false,
}
function lookup(s: typeof adjacent, direction: Direction) {
  const request = { id: s.requests.length + 1, direction, cursor: s.cursor }
  s.requests.push(request)
  return request
}
function follow(s: typeof adjacent, request: Lookup) {
  if (request.result === undefined) {
    s.following = request
    return
  }
  s.following = null
  if (request.result !== "failure") {
    s.route = request.result ?? "list"
    return
  }
  if (s.retry) {
    s.retry = false
    s.following = lookup(s, request.direction)
  } else s.notice = true
}
cases("communications/adjacent", {
  initial: adjacent,
  steps: {
    press(s, direction: Direction) {
      s.pressed = lookup(s, direction)
    },
    prepare(s, at: number) {
      if (!s.prepared || at >= s.expires) {
        s.prepared = lookup(s, "next")
        s.expires = at + 60
      }
    },
    settle(s, { id, result }: { id: number; result: string | null }) {
      const request = s.requests.find((x) => x.id === id)!
      request.result = result
      if ((request === s.pressed || request === s.prepared) && result && result !== "failure")
        s.prefetched.push(result)
      if (request === s.following) follow(s, request)
    },
    sort(s, cursor: number) {
      s.cursor = cursor
    },
    activate(
      s,
      { direction, at, pointer = false }: { direction: Direction; at: number; pointer?: boolean },
    ) {
      const { pressed, prepared } = s
      s.pressed = s.prepared = null
      s.retry = false
      if (pointer && pressed?.direction === direction) follow(s, pressed)
      else if (direction === "next" && prepared && at < s.expires) {
        s.retry = true
        follow(s, prepared)
      } else follow(s, lookup(s, direction))
    },
  },
}).runs(({ press, prepare, settle, sort, activate }) => {
  const next = press("next"),
    failed = settle({ id: 1, result: "failure" }),
    done = settle({ id: 1, result: "B" }),
    key = activate({ at: 20, direction: "next" })
  const first = { id: 1, direction: "next", cursor: 1 } as const,
    second = { ...first, id: 2 }
  return {
    Pointer: [
      [next, failed, { notice: false }],
      [
        activate({ at: 1, direction: "next", pointer: true }),
        { notice: true, requests: [{ ...first, result: "failure" }] },
      ],
    ],
    Keyboard: [[next, key, { requests: [first, second], following: second }]],
    Prepared: [
      [
        prepare(0),
        failed,
        key,
        { following: second },
        settle({ id: 2, result: null }),
        { route: "list" },
      ],
    ],
    Expiry: [
      [
        prepare(0),
        done,
        activate({ at: 60, direction: "next" }),
        { prefetched: ["B"], following: second },
      ],
    ],
    Cursor: [
      [prepare(0), done, sort(2), key, { route: "B", requests: [{ ...first, result: "B" }] }],
    ],
  }
})

type FileData = { name: string; size: number; image: boolean }
type Upload = FileData & {
  status: "queued" | "uploading" | "ready" | "failed"
  attempt: number
  location?: string
  error?: string
  progress?: number
}
const files = { channel: "email", inline: 0, entries: [] as Upload[], selectionError: "" }
function policy(s: typeof files, list: FileData[]) {
  if (s.channel === "text" && (list.length > 1 || list.some((x) => !x.image))) return "one image"
  if (list.reduce((bytes, f) => bytes + f.size, s.inline) >= 20000000) return "size"
  return ""
}
function pump(s: typeof files) {
  if (s.entries.some((x) => x.status === "uploading") || policy(s, s.entries)) return
  const item = s.entries.find((x) => x.status === "queued")
  if (!item) return
  item.status = "uploading"
  return { _tag: "upload", name: item.name, attempt: item.attempt }
}
cases("communications/attachments", {
  initial: files,
  steps: {
    select(s, items: FileData[]) {
      s.selectionError = policy(s, [...s.entries, ...items])
      if (s.selectionError) return
      for (const item of items) s.entries.push({ ...item, status: "queued", attempt: 1 })
      return pump(s)
    },
    inline(s, bytes: number) {
      s.inline = bytes
    },
    switchTo(s, channel: "text" | "email") {
      s.channel = channel
      return pump(s)
    },
    progress(s, { name, attempt, percent }: { name: string; attempt: number; percent: number }) {
      const item = s.entries.find(
        (x) => x.name === name && x.attempt === attempt && x.status === "uploading",
      )
      if (item) item.progress = percent
    },
    finish(
      s,
      {
        name,
        attempt,
        result,
      }: { name: string; attempt: number; result: string[] | "oversized" | "error" },
    ) {
      const item = s.entries.find(
        (x) => x.name === name && x.attempt === attempt && x.status === "uploading",
      )
      if (!item) return
      if (Array.isArray(result) && result.length === 1 && result[0]) {
        item.location = result[0]
        item.status = "ready"
      } else {
        item.status = "failed"
        item.error = result === "oversized" ? "size" : "failure"
      }
      return pump(s)
    },
    retry(s, name: string) {
      const item = s.entries.find((x) => x.name === name && x.status === "failed")
      if (!item || policy(s, s.entries)) return
      item.attempt++
      item.status = "queued"
      delete item.error
      delete item.progress
      return pump(s)
    },
    remove(s, name: string) {
      const active = s.entries.find((x) => x.name === name && x.status === "uploading")
      s.entries = s.entries.filter((x) => x.name !== name)
      s.selectionError = ""
      const next = pump(s)
      return [
        ...(active ? [{ _tag: "abort", name, attempt: active.attempt }] : []),
        ...(next ? [next] : []),
      ]
    },
  },
}).runs(({ select, inline, switchTo, finish, retry, remove }) => {
  const file = (name: string) => ({ name, size: 1, image: true }),
    ab = select([file("A"), file("B")])
  const entry = (name: string, status: Upload["status"]) => ({ ...file(name), status, attempt: 1 }),
    started = (name: string) => ({ _tag: "upload", name, attempt: 1 })
  const a = finish({ name: "A", attempt: 1, result: ["url"] })
  return {
    Policy: [
      [
        ab,
        switchTo("text"),
        { entries: [entry("A", "uploading"), entry("B", "queued")], $outputs: [started("A")] },
      ],
      [
        a,
        {
          entries: [{ ...entry("A", "ready"), location: "url" }, entry("B", "queued")],
          $outputs: [],
        },
      ],
      [remove("A"), { $outputs: [started("B")] }],
    ],
    Retry: [
      [
        select([file("A"), file("B"), file("C")]),
        finish({ name: "A", attempt: 1, result: "error" }),
        retry("A"),
        {
          entries: [
            { ...entry("A", "queued"), attempt: 2 },
            entry("B", "uploading"),
            entry("C", "queued"),
          ],
        },
      ],
      [
        finish({ name: "B", attempt: 1, result: ["url"] }),
        { $outputs: [{ ...started("A"), attempt: 2 }] },
      ],
    ],
    Remove: [
      [
        ab,
        remove("A"),
        a,
        {
          entries: [entry("B", "uploading")],
          $outputs: [started("A"), { _tag: "abort", name: "A", attempt: 1 }, started("B")],
        },
      ],
    ],
    Selection: [
      [switchTo("text"), ab, switchTo("email"), { entries: [], selectionError: "one image" }],
    ],
    Boundary: [
      [
        inline(1000),
        select([{ ...file("A"), size: 19999000 }]),
        { entries: [], selectionError: "size" },
      ],
    ],
  }
})

type Row = { id: string; owner: string; priority: number }
type Cache = Record<"X" | "Y", Row[]>
const row = (id: string) => ({ id, owner: "old", priority: 0 })
cases("communications/bulk-job", {
  initial: {
    views: { X: [row("A")], Y: [row("A"), row("B")] },
    snapshot: {} as Partial<Cache>,
    result: "idle",
  },
  steps: {
    start(
      s,
      { scope, change }: { scope: "X" | string[]; change: "remove" | { priority: number } },
    ) {
      const views: (keyof Cache)[] = scope === "X" ? ["X"] : ["X", "Y"]
      for (const view of views) {
        s.snapshot[view] = s.views[view]
        s.views[view] = s.views[view].flatMap((item) => {
          if (scope !== "X" && !scope.includes(item.id)) return [item]
          return change === "remove" ? [] : [{ ...item, ...change }]
        })
      }
      s.result = "pending"
      return { _tag: "create", scope, change }
    },
    update(s, { id, owner }: { id: string; owner: string }) {
      for (const view of Object.keys(s.views) as (keyof Cache)[])
        s.views[view] = s.views[view].map((item) => (item.id === id ? { ...item, owner } : item))
    },
    finish(s, accepted: boolean) {
      if (!accepted) Object.assign(s.views, s.snapshot)
      s.snapshot = {}
      s.result = accepted ? "success" : "failure"
    },
  },
}).runs(({ start, update, finish }) => {
  const a = row("A"),
    b = row("B"),
    edit = update({ id: "B", owner: "new" }),
    high = { ...a, priority: 1 }
  return {
    Subset: [
      [start({ scope: ["A"], change: "remove" }), { views: { X: [], Y: [b] } }],
      [edit, finish(false), { views: { X: [a], Y: [a, b] }, result: "failure" }],
    ],
    Whole: [
      [
        start({ scope: "X", change: "remove" }),
        {
          views: { X: [], Y: [a, b] },
          $outputs: [{ _tag: "create", scope: "X", change: "remove" }],
        },
      ],
      [edit, finish(false), { views: { X: [a], Y: [a, { ...b, owner: "new" }] } }],
    ],
    Accepted: [
      [
        start({ scope: ["A"], change: { priority: 1 } }),
        finish(true),
        { views: { X: [high], Y: [high, b] }, result: "success" },
      ],
    ],
  }
})

cases("communications/close", {
  initial: {
    reply: "held",
    detail: "open",
    list: "open",
    error: "",
    refresh: "idle",
    advanced: false,
  },
  steps: {
    close(s, valid: boolean) {
      if (!valid) {
        s.error = "field"
        return
      }
      s.reply = "posting"
      return { _tag: "post" }
    },
    posted(s, ok: boolean) {
      if (!ok) {
        s.reply = "restore"
        s.error = "close"
        return
      }
      s.reply = "accepted"
      s.detail = "closed"
      return [{ _tag: "cancelReads" }, { _tag: "status", value: "closed" }]
    },
    status(s, ok: boolean) {
      if (!ok) {
        s.error = "close"
        return
      }
      s.list = "closed"
      s.refresh = "pending"
      s.advanced = true
      return { _tag: "refresh" }
    },
  },
}).runs(({ close, posted, status }) => ({
  Invalid: [[close(false), { error: "field", reply: "held", $outputs: [] }]],
  Post: [
    [close(true), { reply: "posting", $outputs: [{ _tag: "post" }] }],
    [
      posted(false),
      { reply: "restore", detail: "open", list: "open", error: "close", $outputs: [] },
    ],
  ],
  Status: [
    [close(true), posted(true), status(false), { error: "close", detail: "closed", list: "open" }],
  ],
  Success: [
    [
      close(true),
      posted(true),
      status(true),
      { list: "closed", advanced: true, refresh: "pending" },
    ],
  ],
}))

cases("communications/incoming", {
  initial: {
    route: "inbox",
    captured: "",
    listening: false,
    deferred: false,
    busy: false,
    poll: true,
    warning: false,
    queries: 0,
  },
  steps: {
    navigate(s, route: string) {
      s.route = route
    },
    permission(s, result: "denied" | "granted" | "error") {
      if (!s.poll) return
      s.queries++
      if (result === "error") return
      s.poll = s.warning = result === "denied"
    },
    answer(s) {
      s.busy = true
      s.captured = s.route
      s.listening = true
      return { _tag: "accept" }
    },
    accepted(s) {
      if (s.listening) {
        s.deferred = true
        s.listening = false
      }
    },
    timer(s) {
      if (s.deferred && s.captured !== "wizard") s.route = "conversation"
      s.deferred = false
    },
    decline() {
      return [{ _tag: "reject" }, { _tag: "cancel" }, { _tag: "decline" }]
    },
  },
}).runs(({ navigate, permission, answer, accepted, timer }) => ({
  Immediate: [
    [answer(), accepted(), { route: "inbox", deferred: true, $outputs: [{ _tag: "accept" }] }],
    [timer(), { route: "conversation" }],
  ],
  Moved: [[answer(), navigate("wizard"), accepted(), timer(), { route: "conversation" }]],
  Protected: [
    [navigate("wizard"), answer(), navigate("inbox"), accepted(), timer(), { route: "inbox" }],
  ],
  Permission: [
    [
      permission("denied"),
      { warning: true },
      permission("granted"),
      permission("denied"),
      { warning: false, poll: false, queries: 2 },
    ],
  ],
  Silent: [[answer(), { busy: true, listening: true }]],
}))

type Tab = "A" | "B"
cases("communications/outbound", {
  initial: { A: "/inbox", B: "/inbox", activity: [] as Tab[] },
  steps: {
    move(s, { tab, path }: { tab: Tab; path: string }) {
      s[tab] = path
    },
    receive(s, { tab, source, id, path }: { tab: Tab; source: Tab; id: number; path: string }) {
      if (!Number.isSafeInteger(id) || !path.startsWith("/")) return
      if (tab === source) s.activity.push(tab)
      const current = s[tab].split("?")[0]!,
        detail = "/conversation/" + id
      const open = current.startsWith(detail) || current.split("/inbox/")[1] === String(id)
      if (current === path && !open) s[tab] = detail
      return [
        { _tag: "recent", tab, id },
        { _tag: "all", tab, id },
      ]
    },
  },
}).runs(({ move, receive }) => {
  const current = (path: string) => move({ tab: "A", path })
  const notify = (path: string) => receive({ tab: "A", source: "A", id: 12, path })
  const refresh = (tab: Tab) => [
    { _tag: "recent" as const, tab, id: 12 },
    { _tag: "all" as const, tab, id: 12 },
  ]
  const standard = notify("/inbox"),
    detail = "/conversation/12"
  return {
    Same: [
      [
        standard,
        receive({ tab: "B", source: "A", id: 12, path: "/inbox" }),
        { activity: ["A"], A: detail, B: detail, $outputs: [...refresh("A"), ...refresh("B")] },
      ],
    ],
    Moved: [
      [current("/other"), standard, { A: "/other", activity: ["A"], $outputs: refresh("A") }],
    ],
    Query: [[current("/inbox?search=test"), standard, { A: detail }]],
    Prefix: [
      [
        current("/conversation/123"),
        notify("/conversation/123"),
        { A: "/conversation/123", $outputs: refresh("A") },
      ],
    ],
    Nested: [[current("/inbox/123"), notify("/inbox/123"), { A: detail }]],
  }
})

type Draft = { thread: string; body: string; updated: number }
type Restore = { draft: Draft; error: boolean }
const outbox = {
  mounted: "A",
  holds: [] as { draft: Draft; due: number }[],
  posting: [] as Draft[],
  restoring: [] as Restore[],
}
function post(s: typeof outbox, draft: Draft) {
  const queued = s.posting.some((p) => p.thread === draft.thread)
  s.posting.push(draft)
  return queued ? [] : [{ _tag: "post", draft }]
}
function drain(s: typeof outbox, thread: string) {
  if (s.posting.some((x) => x.thread === thread)) return []
  const ready = s.restoring.filter((x) => x.draft.thread === thread)
  s.restoring = s.restoring.filter((x) => x.draft.thread !== thread)
  return ready.map((item) => ({ _tag: s.mounted === thread ? "editor" : "storage", ...item }))
}
function flush(s: typeof outbox, select: (hold: (typeof outbox.holds)[number]) => boolean) {
  const matching = s.holds.filter(select)
  s.holds = s.holds.filter((item) => !select(item))
  return matching.flatMap(({ draft }) => post(s, draft))
}
cases("communications/outbox", {
  initial: outbox,
  steps: {
    navigate(s, thread: string) {
      s.mounted = thread
    },
    hold(s, draft: Draft) {
      if (
        [...s.posting, ...s.holds.map((h) => h.draft)].some(
          (p) => p.thread === draft.thread && p.body === draft.body,
        )
      )
        return
      s.holds.push({ draft, due: draft.updated + 5 })
    },
    undo(s) {
      const item = s.holds.pop()
      if (!item) return
      s.restoring.push({ draft: item.draft, error: false })
      return drain(s, item.draft.thread)
    },
    advance(s, now: number) {
      return flush(s, (h) => h.due <= now)
    },
    immediate(s, draft: Draft) {
      return [...flush(s, (h) => h.draft.thread === draft.thread), ...post(s, draft)]
    },
    finish(s, { thread, ok }: { thread: string; ok: boolean }) {
      const index = s.posting.findIndex((x) => x.thread === thread)
      if (index < 0) return
      const draft = s.posting.splice(index, 1)[0]!
      if (!ok) s.restoring.push({ draft, error: true })
      const next = s.posting.find((x) => x.thread === thread)
      return next ? [{ _tag: "post", draft: next }] : drain(s, thread)
    },
  },
}).runs(({ navigate, hold, undo, advance, immediate, finish }) => {
  const a = { thread: "A", body: "first", updated: 0 },
    b = { thread: "B", body: "second", updated: 2 },
    second = { ...b, thread: "A" },
    note = { ...a, body: "note", updated: 3 }
  const posting = (draft: Draft) => ({ _tag: "post", draft }),
    done = finish({ thread: "A", ok: true })
  return {
    Independent: [
      [
        hold(a),
        navigate("B"),
        hold(b),
        {
          holds: [
            { draft: a, due: 5 },
            { draft: b, due: 7 },
          ],
        },
      ],
      [advance(5), advance(7), { posting: [a, b], holds: [], $outputs: [posting(a), posting(b)] }],
    ],
    Undo: [
      [
        hold(a),
        navigate("B"),
        hold(b),
        undo(),
        { holds: [{ draft: a, due: 5 }], $outputs: [{ _tag: "editor", draft: b, error: false }] },
      ],
    ],
    Ordered: [
      [
        hold(a),
        hold(second),
        immediate(note),
        { holds: [], posting: [a, second, note], $outputs: [posting(a)] },
      ],
      [
        finish({ thread: "A", ok: false }),
        done,
        {
          posting: [note],
          restoring: [{ draft: a, error: true }],
          $outputs: [posting(second), posting(note)],
        },
      ],
      [done, { posting: [], restoring: [], $outputs: [{ _tag: "editor", draft: a, error: true }] }],
    ],
    Repeat: [
      [
        hold(a),
        advance(5),
        hold({ ...a, updated: 6 }),
        { holds: [], posting: [a], $outputs: [posting(a)] },
      ],
    ],
  }
})

type Recording = "A" | "B"
const player = () => ({
  playing: false,
  paused: true,
  time: 0,
  loaded: false,
  seeks: [] as number[],
})
const playback = { A: player(), B: player(), owner: null as Recording | null, claim: 0 }
function start(s: typeof playback, id: Recording) {
  const outputs = []
  if (s.owner && s.owner !== id) {
    s[s.owner].paused = true
    outputs.push({ _tag: "pause", id: s.owner })
  }
  s.owner = id
  s.claim++
  s[id].paused = false
  outputs.push({ _tag: "play", id, claim: s.claim })
  return outputs
}
cases("communications/playback", {
  initial: playback,
  steps: {
    toggle(s, id: Recording) {
      if (s.owner !== id) return start(s, id)
      if (!s[id].playing) return
      s.owner = null
      s[id].paused = true
      s[id].playing = false
      return { _tag: "pause", id }
    },
    finish(s, { id, claim, ok }: { id: Recording; claim: number; ok: boolean }) {
      if (s.owner !== id || s.claim !== claim) return
      s[id].playing = ok
      if (!ok) s.owner = null
    },
    jump(s, { id, time }: { id: Recording; time: number }) {
      if (s[id].loaded) s[id].time = time
      else s[id].seeks.push(time)
      return start(s, id)
    },
    load(s, id: Recording) {
      s[id].loaded = true
      return s[id].seeks.splice(0).map((time) => {
        s[id].time = time
        return { _tag: "seek", id, time }
      })
    },
    paused(s, id: Recording) {
      if (!s[id].paused) return
      if (s.owner === id) s.owner = null
      s[id].playing = false
    },
    unmount(s, id: Recording) {
      if (s.owner === id) {
        s.owner = null
        s[id].paused = true
      }
    },
  },
}).runs(({ toggle, finish, jump, load, paused }) => {
  const a = toggle("A"),
    one = { _tag: "play" as const, id: "A" as const, claim: 1 },
    playing = { ...player(), paused: false, playing: true }
  return {
    Switch: [
      [
        a,
        toggle("B"),
        {
          owner: "B",
          $outputs: [one, { _tag: "pause", id: "A" }, { _tag: "play", id: "B", claim: 2 }],
        },
      ],
      [
        finish({ id: "A", claim: 1, ok: false }),
        finish({ id: "B", claim: 2, ok: true }),
        { owner: "B", B: playing },
      ],
    ],
    Double: [[a, a, { owner: "A", claim: 1, $outputs: [one] }]],
    Seek: [
      [
        jump({ id: "A", time: 8 }),
        jump({ id: "A", time: 23 }),
        { A: { ...player(), paused: false, seeks: [8, 23] } },
      ],
      [
        load("A"),
        {
          A: { ...player(), paused: false, loaded: true, time: 23 },
          $outputs: [
            { _tag: "seek", id: "A", time: 8 },
            { _tag: "seek", id: "A", time: 23 },
          ],
        },
      ],
    ],
    Resume: [
      [
        a,
        finish({ id: "A", claim: 1, ok: true }),
        a,
        a,
        finish({ id: "A", claim: 2, ok: true }),
        paused("A"),
        { owner: "A", A: playing },
      ],
    ],
  }
})

cases("communications/selection", {
  initial: { order: [..."ABCD"], selected: new Set<string>(), all: false, anchor: "" },
  steps: {
    toggle(
      s,
      { id, checked = true, shift = false }: { id: string; checked?: boolean; shift?: boolean },
    ) {
      if (s.all) {
        s.all = false
        s.selected.clear()
        return
      }
      const previous = s.anchor
      s.anchor = id
      const change = (key: string) => (checked ? s.selected.add(key) : s.selected.delete(key))
      if (!previous || !shift) {
        change(id)
        return
      }
      const a = s.order.indexOf(id),
        b = s.order.indexOf(previous)
      if (a < 0 || b < 0) return
      s.order.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(change)
    },
    refresh(s, ids: string[]) {
      s.order = ids
    },
    all(s, on: boolean) {
      s.all = on
      if (on) s.selected.clear()
    },
    clear(s) {
      s.selected.clear()
      s.all = false
      s.anchor = ""
    },
  },
}).runs(({ toggle, refresh, all, clear }) => {
  const b = toggle({ id: "B" }),
    c = toggle({ id: "C", shift: true }),
    d = toggle({ id: "D", shift: true })
  return {
    Range: [
      [
        toggle({ id: "D" }),
        toggle({ id: "B", shift: true }),
        { selected: new Set("BCD"), anchor: "B" },
      ],
      [toggle({ id: "C", shift: true, checked: false }), { selected: new Set("D") }],
    ],
    Missing: [
      [b, refresh([..."ACD"]), c, { selected: new Set("B"), anchor: "C" }],
      [d, { selected: new Set("BCD") }],
    ],
    All: [
      [b, all(true), { selected: new Set(), all: true }],
      [toggle({ id: "D", checked: false }), c, { all: false, selected: new Set("BC") }],
    ],
    Reset: [[toggle({ id: "A" }), clear(), d, { selected: new Set("D") }]],
  }
})

const suggestion = {
  channel: "email",
  eligible: true,
  attempted: false,
  version: 0,
  phase: "idle",
  preview: "",
  editor: "",
  error: "",
  poll: Infinity,
  deadline: Infinity,
}
function cancel(s: typeof suggestion) {
  s.phase = "idle"
  s.preview = ""
  s.poll = s.deadline = Infinity
  s.version++
}
cases("communications/suggested-reply", {
  initial: suggestion,
  steps: {
    load(s, complete: boolean) {
      if (!complete || s.attempted || !s.eligible) return
      s.attempted = true
      s.phase = "preparing"
      s.version++
      return { _tag: "refresh", version: s.version }
    },
    fresh(s, { version, eligible, at }: { version: number; eligible: boolean; at: number }) {
      if (version !== s.version || s.phase !== "preparing") return
      s.eligible = eligible
      if (!eligible) {
        cancel(s)
        return
      }
      s.phase = "generating"
      s.deadline = at + 300
      return { _tag: "generate", version }
    },
    result(
      s,
      {
        version,
        at,
        outcome,
      }: {
        version: number
        at: number
        outcome: { delay?: number } | { text: string; thread: string } | "failed"
      },
    ) {
      if (version !== s.version || s.phase !== "generating") return
      if (outcome === "failed" || ("text" in outcome && outcome.thread !== "A")) {
        s.error = "failure"
        cancel(s)
        return
      }
      if ("text" in outcome) {
        s.preview = outcome.text
        s.phase = "collapsed"
        s.poll = s.deadline = Infinity
        return
      }
      s.poll = at + (outcome.delay ?? 2)
    },
    advance(s, at: number) {
      if (at >= s.deadline) {
        cancel(s)
        s.error = "timeout"
        return { _tag: "cancel" }
      }
      if (at >= s.poll) {
        s.poll = Infinity
        return { _tag: "poll", version: s.version }
      }
      return
    },
    channel(s, channel: string) {
      if (s.channel !== channel) {
        s.channel = channel
        cancel(s)
      }
    },
    reopen(s) {
      cancel(s)
      s.attempted = false
      s.error = ""
    },
    insert(s, ok: boolean) {
      if (s.preview && ok) {
        s.editor = s.preview
        s.preview = ""
        s.phase = "idle"
      }
    },
  },
}).runs(({ load, fresh, result, advance, channel, reopen, insert }) => {
  const read = load(true),
    start = fresh({ version: 1, eligible: true, at: 0 }),
    pending = result({ version: 1, at: 0, outcome: {} }),
    reply = result({ version: 1, at: 2, outcome: { thread: "A", text: "hello" } })
  const refresh = { _tag: "refresh" as const, version: 1 }
  return {
    Pages: [
      [
        load(false),
        { $outputs: [] },
        read,
        start,
        { $outputs: [refresh, { _tag: "generate", version: 1 }] },
      ],
    ],
    Recheck: [
      [read, fresh({ version: 1, eligible: false, at: 0 }), { phase: "idle", $outputs: [refresh] }],
    ],
    Preview: [
      [
        read,
        start,
        pending,
        { poll: 2 },
        advance(2),
        reply,
        {
          preview: "hello",
          phase: "collapsed",
          editor: "",
          $outputs: [{ _tag: "poll", version: 1 }],
        },
      ],
      [insert(false), { preview: "hello" }, insert(true), { editor: "hello", preview: "" }],
    ],
    Late: [
      [
        read,
        start,
        channel("text"),
        reply,
        { preview: "" },
        channel("email"),
        read,
        { $outputs: [], attempted: true },
      ],
    ],
    Timeout: [
      [
        read,
        start,
        pending,
        { phase: "generating" },
        ...Array.from({ length: 149 }, (_, i) => (i + 1) * 2).flatMap((at) => [
          advance(at),
          { $outputs: [{ _tag: "poll" as const, version: 1 }] },
          result({ version: 1, at, outcome: {} }),
        ]),
        advance(300),
        { error: "timeout", $outputs: [{ _tag: "cancel" }] },
        reopen(),
        read,
        { phase: "preparing", attempted: true },
      ],
    ],
  }
})

const translation = (id: string) => ({
  id,
  text: "",
  regenerations: 0,
  completed: null as number | null,
  failed: null as number | null,
  reason: "",
})
type Settlement = { id: string; at: number } & ({ text: string } | { reason: string })
cases("communications/translation", {
  initial: {
    rows: { old: translation("A"), latest: translation("B") } as Record<
      string,
      ReturnType<typeof translation> | null
    >,
    pending: [] as { key: string; event: Settlement }[],
  },
  steps: {
    replace(s, id: string | null) {
      s.rows.latest = id ? translation(id) : null
    },
    regenerated(s, count: number) {
      s.rows.latest!.regenerations = count
    },
    receive(s, event: Settlement) {
      const outputs = []
      for (const [key, row] of Object.entries(s.rows)) {
        if (!row) outputs.push({ _tag: "invalidate", key })
        else if (row.id === event.id) {
          s.pending.push({ key, event })
          outputs.push({ _tag: "cancel", key })
        }
      }
      return outputs
    },
    cancelled(s) {
      const item = s.pending.shift()
      if (!item) return
      const { key, event } = item,
        row = s.rows[key]
      if (!row || row.id !== event.id) return
      const time = row.completed ?? row.failed
      if (time !== null && Number.isFinite(time) && Number.isFinite(event.at) && event.at < time)
        return
      if ("text" in event) {
        row.text = event.text
        row.completed = event.at
        row.reason = ""
        row.failed = null
      } else {
        row.failed = event.at
        row.reason = event.reason
        row.completed = null
      }
    },
  },
}).runs(({ receive, replace, cancelled, regenerated }) => {
  const done = receive({ id: "B", text: "new", at: 10 }),
    old = translation("A"),
    latest = translation("B"),
    translated = { ...latest, text: "new", completed: 10 }
  return {
    Versions: [
      [
        receive({ id: "A", text: "old", at: 10 }),
        cancelled(),
        { rows: { old: { ...old, text: "old", completed: 10 }, latest } },
      ],
    ],
    Unknown: [
      [
        replace(null),
        done,
        { rows: { old, latest: null }, $outputs: [{ _tag: "invalidate", key: "latest" }] },
      ],
    ],
    Race: [[done, replace("C"), cancelled(), { rows: { old, latest: translation("C") } }]],
    Order: [
      [
        done,
        cancelled(),
        receive({ id: "B", at: 9, reason: "error" }),
        cancelled(),
        { rows: { old, latest: translated } },
      ],
      [
        receive({ id: "B", at: 10, reason: "error" }),
        cancelled(),
        { rows: { old, latest: { ...translated, completed: null, failed: 10, reason: "error" } } },
      ],
    ],
    Count: [
      [
        regenerated(2),
        done,
        cancelled(),
        { rows: { old, latest: { ...translated, regenerations: 2 } } },
      ],
    ],
  }
})

const editor = { typing: false, due: Infinity, text: "", mounted: true }
function stop(s: typeof editor) {
  if (!s.typing) return
  s.typing = false
  s.due = Infinity
  return { _tag: "stop" }
}
cases("communications/typing", {
  initial: editor,
  steps: {
    key(s, at: number) {
      if (!s.mounted) return
      s.due = at + 3
      if (s.typing) return
      s.typing = true
      return { _tag: "start" }
    },
    advance(s, at: number) {
      if (at >= s.due) return stop(s)
      return
    },
    unmount(s) {
      s.mounted = false
      return stop(s)
    },
    reject() {
      /* best-effort calls have no failure transition */
    },
    programmatic(s, text: string) {
      s.text = text
    },
  },
}).runs(({ key, advance, unmount, reject, programmatic }) => {
  const start = { _tag: "start" },
    end = { _tag: "stop" }
  return {
    Burst: [
      [key(0), key(2), advance(3), { typing: true, $outputs: [start] }],
      [advance(5), key(6), { $outputs: [end, start] }],
    ],
    Unmount: [[key(0), unmount(), advance(3), { typing: false, $outputs: [start, end] }]],
    Failure: [
      [key(0), reject(), key(1), key(2), { typing: true, $outputs: [start] }],
      [advance(5), { $outputs: [end] }],
    ],
    Restore: [
      [
        programmatic("draft"),
        programmatic("saved"),
        programmatic(""),
        { typing: false, $outputs: [] },
      ],
    ],
  }
})
