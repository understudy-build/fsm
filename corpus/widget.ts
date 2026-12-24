import { suite } from "./suite.js"

export const { cases, examples } = suite()

const alerts = {
  open: true,
  hidden: false,
  connected: true,
  atBottom: true,
  unread: 0,
  scrolls: 0,
  sounds: [] as number[],
  trailing: false,
  latest: "",
}
function playTrailing(s: typeof alerts, now: number) {
  const due = (s.sounds.at(-1) ?? -Infinity) + 400
  if (s.trailing && now >= due) {
    s.sounds.push(due)
    s.trailing = false
  }
}
cases("widget/alerts", {
  initial: alerts,
  steps: {
    view(s, change: Partial<Pick<typeof alerts, "open" | "hidden" | "connected" | "atBottom">>) {
      Object.assign(s, change)
      if (s.open && (change.open || s.atBottom) && s.unread) {
        s.unread = 0
        s.scrolls++
      }
    },
    receive(
      s,
      { at, from = "agent", control = false }: { at: number; from?: string; control?: boolean },
    ) {
      playTrailing(s, at)
      s.latest = from
      if (from !== "agent" || !s.connected) return
      if (s.hidden && !control) {
        if (at - (s.sounds.at(-1) ?? -Infinity) >= 400) s.sounds.push(at)
        else s.trailing = true
      }
      if (!s.open || !s.atBottom) s.unread++
    },
    advance: playTrailing,
  },
}).runs(({ view, receive, advance }) => ({
  Hidden: [[view({ hidden: true }), receive({ at: 0 }), { sounds: [0], unread: 0 }]],
  Reading: [
    [view({ atBottom: false }), receive({ at: 0 }), receive({ at: 10 }), { unread: 2, sounds: [] }],
    [view({ atBottom: true }), { unread: 0, scrolls: 1 }],
  ],
  Signal: [
    [
      view({ hidden: true, open: false }),
      receive({ at: 0, control: true }),
      { unread: 1, sounds: [] },
    ],
  ],
  Burst: [
    [
      view({ hidden: true, open: false }),
      receive({ at: 0 }),
      receive({ at: 100 }),
      receive({ at: 200 }),
      { unread: 3, sounds: [0] },
    ],
    [advance(400), { sounds: [0, 400] }],
  ],
}))

type Frame = { key: number; text: string }
const delivery = {
  connected: true,
  preparations: 0,
  pending: {} as Record<number, string>,
  unsent: {} as Record<number, string>,
  confirmed: [] as string[],
}
function transmit(s: typeof delivery, frame: Frame) {
  if (!s.connected) {
    s.unsent[frame.key] = frame.text
    return
  }
  s.pending[frame.key] = frame.text
  delete s.unsent[frame.key]
  return { _tag: "send" as const, ...frame }
}
cases("widget/delivery", {
  initial: delivery,
  steps: {
    socket(s, open: boolean) {
      s.connected = open
    },
    submit(s, { key, text, failed }: Frame & { failed?: boolean }) {
      s.preparations++
      if (!failed) return transmit(s, { key, text })
      s.unsent[key] = text
      return
    },
    retry(s, key: number) {
      const text = s.unsent[key]
      if (text !== undefined) return transmit(s, { key, text })
      return
    },
    reject(s, { key, text }: Frame) {
      delete s.pending[key]
      s.unsent[key] = text
    },
    echo(s, { key, text }: Frame) {
      delete s.pending[key]
      delete s.unsent[key]
      s.confirmed.push(text)
    },
  },
}).runs(({ socket, submit, retry, reject, echo }) => {
  const a = { key: 1, text: "A" },
    b = { key: 1, text: "B" }
  const sent = (frame: Frame) => ({ _tag: "send" as const, ...frame })
  return {
    Retry: [
      [socket(false), submit(a), retry(1), { unsent: { 1: "A" }, $outputs: [] }],
      [
        socket(true),
        retry(1),
        { pending: { 1: "A" }, unsent: {}, $outputs: [sent(a)] },
        reject(a),
        { pending: {}, unsent: { 1: "A" } },
      ],
    ],
    Late: [
      [
        submit(a),
        reject(a),
        { unsent: { 1: "A" } },
        echo(a),
        { confirmed: ["A"], unsent: {}, pending: {} },
      ],
    ],
    Preparation: [
      [
        submit({ ...a, failed: true }),
        { $outputs: [], unsent: { 1: "A" } },
        retry(1),
        { preparations: 1, $outputs: [sent(a)] },
      ],
    ],
    Collision: [
      [submit(a), submit(b), { $outputs: [sent(a), sent(b)], pending: { 1: "B" } }],
      [echo(a), { confirmed: ["A"], pending: {} }],
    ],
  }
})

cases("widget/first-message", {
  initial: {
    held: "",
    email: "",
    visible: [] as string[],
    sent: [] as string[],
    route: "capture",
    step: 0,
    due: Infinity,
    interval: 800,
    impressions: 0,
    captures: 0,
  },
  steps: {
    submit(s, text: string) {
      if (!s.email) s.held = text
      else s.sent.push(text)
    },
    mount(s, preview: boolean) {
      if (s.held) s.visible.push(s.held)
      s.interval = preview ? 0 : 800
      s.due = s.interval
      s.step = 0
    },
    advance(s, now: number) {
      while (s.due <= now && s.step < 3) {
        s.step++
        if (s.step === 2) s.visible.push("intro")
        if (s.step === 3) {
          s.visible.push("form")
          if (!s.impressions) s.impressions++
        }
        s.due += s.interval
      }
    },
    capture(s, email: string) {
      s.email = email
      if (s.held) s.sent.push(s.held)
      s.held = ""
      s.captures++
      s.route = "conversation"
    },
    unmount(s) {
      s.due = Infinity
    },
  },
}).runs(({ submit, mount, advance, capture, unmount }) => ({
  Normal: [
    [submit("A"), mount(false), advance(1600), { visible: ["A", "intro"], sent: [] }],
    [
      advance(2400),
      capture("a@example.org"),
      { visible: ["A", "intro", "form"], route: "conversation", sent: ["A"], impressions: 1 },
    ],
  ],
  Replace: [
    [submit("A"), submit("B"), { held: "B" }],
    [mount(false), advance(2400), capture("a@example.org"), { sent: ["B"], held: "" }],
  ],
  Leave: [[mount(false), advance(1000), unmount(), advance(3000), { visible: [], impressions: 0 }]],
  Preview: [[mount(true), advance(0), { visible: ["intro", "form"] }]],
}))

type Page = "older" | "recent"
cases("widget/history", {
  initial: {
    records: [] as number[],
    latest: 0,
    pages: 0,
    complete: false,
    loader: "idle",
    requests: [] as { before: number; known: number[] }[],
  },
  steps: {
    request(s, { page, now, closed = false }: { page: Page; now: number; closed?: boolean }) {
      if (page === "older") s.loader = "pending"
      if (!closed)
        s.requests.push(
          page === "older"
            ? { before: s.records[0] ?? now, known: [] }
            : { before: now, known: [...s.records] },
        )
    },
    reply(s, { page, records }: { page: Page; records: number[] }) {
      if (page === "older") {
        s.pages++
        s.complete = records.length < 100
        s.loader = "success"
      }
      s.records = [...new Set([...s.records, ...records])].sort((a, b) => a - b)
      if (records.length) s.latest = records[0]!
    },
    reject(s, page: Page) {
      if (page === "older") s.loader = "failed"
    },
  },
}).runs(({ request, reply, reject }) => {
  const older = request({ page: "older", now: 300 }),
    recent = request({ page: "recent", now: 300 })
  const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from - i)
  return {
    Pages: [
      [older, reply({ page: "older", records: range(200, 100) }), { latest: 200, complete: false }],
      [
        older,
        reply({ page: "older", records: range(100, 10) }),
        {
          requests: [
            { before: 300, known: [] },
            { before: 101, known: [] },
          ],
          latest: 100,
          complete: true,
          pages: 2,
        },
      ],
    ],
    Refresh: [
      [
        older,
        recent,
        reply({ page: "recent", records: [201] }),
        { latest: 201, loader: "pending" },
      ],
      [reply({ page: "older", records: [] }), { loader: "success", complete: true, latest: 201 }],
    ],
    Failure: [
      [older, recent, reject("recent"), { loader: "pending" }],
      [reject("older"), { loader: "failed" }],
    ],
    Closed: [
      [request({ page: "older", now: 300, closed: true }), { loader: "pending", requests: [] }],
    ],
  }
})

cases("widget/keyboard", {
  initial: {
    list: ["A", "B", "C"],
    stop: "C",
    focus: "",
    child: false,
    scrolls: [] as string[],
    prevented: false,
  },
  steps: {
    focus(s, { id, child = false }: { id: string; child?: boolean }) {
      s.child = child
      s.focus = id
      s.stop = s.list.includes(id) ? id : (s.list.at(-1) ?? "")
    },
    list(s, ids: string[]) {
      s.list = ids
      if (!ids.includes(s.stop)) s.stop = ids.at(-1) ?? ""
      if (!ids.includes(s.focus)) s.focus = ""
    },
    key(s, { key, missing }: { key: "up" | "down" | "home" | "end"; missing?: string }) {
      s.prevented = false
      if (s.child) return
      const i = s.list.indexOf(s.focus)
      const destination = s.list[{ up: i - 1, down: i + 1, home: 0, end: s.list.length - 1 }[key]]
      if (!destination || destination === missing || destination === s.focus) return
      s.focus = s.stop = destination
      s.scrolls.push(destination)
      s.prevented = true
    },
  },
}).runs(({ focus, list, key }) => ({
  Arrival: [
    [
      focus({ id: "C" }),
      key({ key: "up" }),
      list(["A", "B", "C", "D"]),
      { focus: "B", stop: "B", scrolls: ["B"] },
    ],
    [focus({ id: "composer" }), { stop: "D" }],
  ],
  Child: [[focus({ id: "B", child: true }), key({ key: "down" }), { stop: "B", prevented: false }]],
  Removal: [[focus({ id: "B" }), list(["A", "C"]), { stop: "C", focus: "", scrolls: [] }]],
  Boundary: [[focus({ id: "A" }), key({ key: "up" }), { focus: "A", prevented: false }]],
  Missing: [
    [focus({ id: "B" }), key({ key: "down", missing: "C" }), { focus: "B", prevented: false }],
  ],
}))

const panel = {
  position: 0,
  mode: "default",
  input: "",
  minimize: Infinity,
  restore: Infinity,
}
function restore(s: typeof panel) {
  s.minimize = s.restore = Infinity
  if (!s.input && s.mode === "auto") {
    s.mode = "default"
  }
}
function advanceScroll(s: typeof panel, now: number) {
  if (now >= s.minimize) {
    s.minimize = Infinity
    if (!s.input && s.mode === "default") {
      s.mode = "auto"
    }
  }
  if (now >= s.restore) restore(s)
}
cases("widget/minimize", {
  initial: panel,
  steps: {
    scroll(s, { y, at }: { y: number; at: number }) {
      advanceScroll(s, at)
      const movement = y - s.position
      s.position = y
      if (!movement || s.input) return
      if (movement < 0) restore(s)
      else if (s.mode !== "manual") {
        if (s.mode === "default" && !Number.isFinite(s.minimize)) s.minimize = at + 500
        s.restore = at + 1000
      }
    },
    type(s, text: string) {
      s.input = text
    },
    manual(s) {
      s.mode = "manual"
    },
    advance: advanceScroll,
  },
}).runs(({ scroll, type, manual, advance }) => ({
  Continuous: [
    [
      scroll({ y: 1, at: 0 }),
      scroll({ y: 2, at: 300 }),
      scroll({ y: 3, at: 450 }),
      { minimize: 500, restore: 1450 },
    ],
    [advance(500), { mode: "auto" }, advance(1450), { mode: "default" }],
  ],
  Reverse: [
    [
      scroll({ y: 1, at: 0 }),
      advance(600),
      { mode: "auto" },
      scroll({ y: 0, at: 600 }),
      { mode: "default" },
    ],
  ],
  Manual: [[manual(), scroll({ y: -1, at: 0 }), { mode: "manual" }]],
  Draft: [
    [
      type(" "),
      scroll({ y: 1, at: 0 }),
      { minimize: Infinity },
      advance(2000),
      { mode: "default" },
    ],
  ],
}))

cases("widget/opening-focus", {
  initial: { cycle: "closed", due: Infinity, focus: [] as string[] },
  steps: {
    layout(
      s,
      {
        at,
        size,
        disabled,
        preview,
      }: {
        at: number
        size: "mobile" | "standard" | "large"
        disabled?: boolean
        preview?: boolean
      },
    ) {
      if (preview) {
        s.cycle = "complete"
        s.due = Infinity
        return
      }
      if (s.cycle === "complete") return
      const target = size === "mobile" ? "input" : "dialog"
      if (target === "input" && disabled) {
        s.cycle = "waiting"
        s.due = Infinity
        return
      }
      if (s.cycle === target) return
      s.cycle = target
      s.due = at + (size === "large" ? 350 : 550)
    },
    close(s) {
      s.cycle = "closed"
      s.due = Infinity
    },
    advance(s, at: number) {
      if (at >= s.due) {
        s.focus.push(s.cycle)
        s.cycle = "complete"
        s.due = Infinity
      }
    },
  },
}).runs(({ layout, close, advance }) => ({
  Mobile: [
    [layout({ at: 0, size: "mobile", disabled: true }), advance(1000), { focus: [] }],
    [
      layout({ at: 1000, size: "mobile" }),
      advance(1550),
      layout({ at: 1600, size: "mobile", disabled: true }),
      advance(2500),
      { focus: ["input"] },
    ],
  ],
  Resize: [[layout({ at: 0, size: "standard" }), layout({ at: 200, size: "large" }), { due: 550 }]],
  Switch: [
    [
      layout({ at: 0, size: "large" }),
      layout({ at: 200, size: "mobile" }),
      advance(350),
      { focus: [], due: 750 },
      advance(750),
      { focus: ["input"], cycle: "complete" },
    ],
  ],
  Preview: [
    [
      layout({ at: 0, size: "large", preview: true }),
      layout({ at: 100, size: "large" }),
      advance(1000),
      { focus: [], cycle: "complete" },
    ],
    [close(), layout({ at: 1000, size: "large" }), advance(1350), { focus: ["dialog"] }],
  ],
}))

type Choice = "positive" | "negative"
const rating = {
  online: true,
  menu: false,
  submitted: false,
  choice: "",
  banners: [] as number[],
  sent: [] as { choice: string; reason?: string }[],
  attempts: 0,
}
function rate(s: typeof rating, reason?: string) {
  if (!s.choice || s.submitted) return
  s.submitted = true
  s.attempts++
  s.banners.push(3000)
  if (s.online) s.sent.push(reason ? { choice: s.choice, reason } : { choice: s.choice })
}
cases("widget/rating", {
  initial: rating,
  steps: {
    select(s, choice: Choice) {
      if (s.submitted) return
      s.choice = choice
      if (choice === "negative") {
        s.menu = true
      } else rate(s)
    },
    reason(s, why: string) {
      if (s.choice && !s.submitted) {
        s.menu = false
        rate(s, why)
      }
    },
    dismiss(s) {
      s.menu = false
      if (s.choice === "negative") rate(s)
    },
    socket(s, online: boolean) {
      s.online = online
    },
    remote(s, choice: Choice) {
      s.choice = choice
      s.submitted = true
    },
  },
}).runs(({ select, reason, dismiss, socket, remote }) => ({
  Positive: [[select("positive"), { sent: [{ choice: "positive" }], banners: [3000] }]],
  Reason: [
    [
      select("negative"),
      { menu: true, sent: [] },
      reason("inaccurate"),
      { menu: false, sent: [{ choice: "negative", reason: "inaccurate" }] },
    ],
  ],
  Dismiss: [[select("negative"), dismiss(), { menu: false, sent: [{ choice: "negative" }] }]],
  Offline: [
    [
      socket(false),
      select("positive"),
      socket(true),
      select("positive"),
      { sent: [], banners: [3000], attempts: 1, submitted: true },
    ],
  ],
  Remote: [
    [
      select("negative"),
      remote("positive"),
      { choice: "positive", menu: true, submitted: true, sent: [] },
    ],
  ],
}))

cases("widget/receipt", {
  initial: { marker: null as number | null, received: [] as number[] },
  steps: {
    batch(s, records: { id: number; agent: boolean }[]) {
      const marker = s.marker
      if (marker === null) {
        s.marker = records[0]?.id ?? null
        return
      }
      const selected = records.filter((r) => r.agent && r.id > marker).map((r) => r.id)
      s.received.push(...selected)
      s.marker = selected[0] ?? marker
    },
    live(s, id: number) {
      s.marker = id
      s.received.push(id)
    },
  },
}).runs(({ batch, live }) => {
  const agent = (id: number) => ({ id, agent: true })
  const refresh = batch([{ id: 12, agent: false }, agent(11), agent(10), agent(9)])
  return {
    First: [
      [batch([agent(9), agent(8)]), { marker: 9, received: [] }],
      [refresh, { marker: 11, received: [11, 10] }],
      [refresh, { marker: 11, received: [11, 10] }],
    ],
    Replay: [[batch([agent(20)]), live(20), { received: [20] }]],
    Late: [
      [
        batch([agent(20)]),
        live(18),
        { marker: 18, received: [18] },
        batch([agent(20), agent(19), agent(18)]),
        { marker: 20, received: [18, 20, 19] },
      ],
    ],
  }
})

const connection = {
  online: true,
  connected: true,
  pending: ["A", "B"],
  unsent: [] as string[],
  retries: 0,
  due: Infinity,
  attempts: [] as number[],
}
function reconnect(s: typeof connection, at: number) {
  s.due = Infinity
  if (s.online && s.retries <= 15) {
    s.retries++
    s.attempts.push(at)
  }
}
cases("widget/reconnect", {
  initial: connection,
  steps: {
    disconnected(s, retries: number) {
      s.connected = false
      s.retries = retries
    },
    error(s, at: number) {
      s.unsent.push(...s.pending.splice(0))
      s.due = s.online && s.retries <= 15 ? at + 2 : Infinity
    },
    advance(s, at: number) {
      if (at >= s.due) reconnect(s, s.due)
    },
    close(s) {
      s.connected = false
    },
    open(s) {
      s.connected = true
      s.retries = 0
    },
    offline(s) {
      s.online = false
      s.due = Infinity
    },
    online(s, at: number) {
      s.online = true
      s.retries = 0
      if (!s.connected) reconnect(s, at)
    },
  },
}).runs(({ disconnected, error, advance, close, offline, online }) => ({
  Close: [[close(), advance(3), { pending: ["A", "B"], attempts: [] }]],
  Flap: [
    [error(0), close(), advance(1), offline(), { pending: [], unsent: ["A", "B"], due: Infinity }],
    [advance(6), online(6), { attempts: [6], retries: 1 }],
  ],
  Burst: [
    [error(0), error(1), advance(2), { attempts: [] }],
    [advance(3), { attempts: [3] }],
  ],
  Limit: [
    [disconnected(15), error(0), advance(2), { attempts: [2], retries: 16 }],
    [error(2), advance(4), { attempts: [2], retries: 16 }],
  ],
}))

cases("widget/resend-code", {
  initial: {
    destination: "A",
    requests: [] as string[],
    lock: false,
    clicked: false,
    verifying: false,
    delivery: "idle",
  },
  steps: {
    click(s) {
      if (!s.destination || s.lock || s.verifying) return
      s.requests.push(s.destination)
      s.clicked = s.lock = true
      s.delivery = "pending"
    },
    finish(s, result: "accepted" | "rejected") {
      s.delivery = result
    },
    remount(s) {
      s.clicked = false
    },
    verify(s) {
      s.verifying = true
    },
    save(s, destination: string) {
      s.destination = destination
      s.lock = false
    },
  },
}).runs(({ click, finish, remount, verify, save }) => ({
  Success: [
    [click(), { clicked: true, lock: true, requests: ["A"] }],
    [finish("accepted"), click(), { lock: true, requests: ["A"] }],
  ],
  Failure: [[click(), finish("rejected"), { clicked: true, lock: true }]],
  Remount: [
    [click(), remount(), { clicked: false, lock: true }],
    [verify(), save("B"), click(), { lock: false, verifying: true, requests: ["A"] }],
  ],
}))

type Patch = Record<string, string | null>
const contact = {
  memory: {} as Patch,
  written: new Set<string>(),
  patch: {} as Patch,
  revision: 0,
  delay: 5000,
  due: Infinity,
  online: true,
  frames: [] as ({ at: number; patch: Patch; revision: number } | "snapshot")[],
}
function flushContact(s: typeof contact, at: number) {
  s.due = Infinity
  if (!s.online || !Object.keys(s.patch).length) return
  s.frames.push({ at, patch: { ...s.patch }, revision: s.revision })
  s.due = at + s.delay
}
cases("widget/revisions", {
  initial: contact,
  steps: {
    persist(s, { field, value, at }: { field: string; value: string | null; at: number }) {
      s.memory[field] = s.patch[field] = value
      s.written.add(field)
      s.revision = Math.max(at, s.revision + 1)
      s.delay = 5000
      flushContact(s, at)
    },
    offline(s) {
      s.online = false
    },
    open(s, at: number) {
      s.online = true
      flushContact(s, at)
      s.frames.push("snapshot")
    },
    advance(s, at: number) {
      while (s.due <= at) {
        s.delay = Math.min(60000, s.delay * 2)
        flushContact(s, s.due)
      }
    },
    ack(s, revision: number) {
      if (revision < s.revision) return
      s.due = Infinity
      s.patch = {}
      s.delay = 5000
    },
    hint(s, values: Patch) {
      Object.assign(s.memory, values)
    },
    snapshot(s, values: Patch) {
      for (const key of Object.keys({ ...s.memory, ...values }))
        if (!s.written.has(key)) s.memory[key] = values[key] ?? null
    },
  },
}).runs(({ persist, offline, open, advance, ack, hint, snapshot }) => {
  const name = { field: "name", value: "A", at: 100 },
    phone = { field: "phone", value: "B", at: 100 }
  const initial = persist(name),
    cleared = persist({ ...name, value: null })
  const a = { name: "A" },
    removed = { name: null },
    both = { name: "A", phone: "B" }
  const sent = (at: number) => ({ at, patch: a, revision: 1 })
  return {
    Race: [
      [
        initial,
        cleared,
        {
          frames: [
            { at: 100, patch: a, revision: 100 },
            { at: 100, patch: removed, revision: 101 },
          ],
        },
      ],
      [ack(100), snapshot(a), { patch: removed, memory: removed }],
      [ack(101), snapshot(a), { patch: {}, memory: removed, due: Infinity }],
    ],
    Offline: [
      [
        offline(),
        initial,
        persist(phone),
        open(200),
        { frames: [{ at: 200, revision: 101, patch: both }, "snapshot"] },
      ],
    ],
    Backoff: [
      [
        persist({ ...name, at: 0 }),
        advance(35000),
        { frames: [0, 5000, 15000, 35000].map(sent), delay: 40000, due: 75000 },
      ],
      [
        persist({ ...phone, at: 36000 }),
        {
          frames: [
            ...[0, 5000, 15000, 35000].map(sent),
            { at: 36000, revision: 36000, patch: both },
          ],
          delay: 5000,
          due: 41000,
        },
      ],
    ],
    Hint: [[hint(a), snapshot({}), { memory: removed }]],
  }
})

type Session = { credential: string; conversation: string }
cases("widget/session", {
  initial: {
    stored: "",
    conversation: "",
    requests: [] as string[],
    status: "idle",
    historyComplete: false,
    newVisitor: false,
    actions: [] as string[],
  },
  steps: {
    initialize(s, prior: Session | null) {
      s.status = "loading"
      s.stored = prior?.credential ?? ""
      s.conversation = prior?.conversation ?? ""
      s.requests.push(s.stored)
    },
    respond(s, result: Session | "unauthorized" | "missing" | "malformed") {
      if (s.status !== "loading") return
      if (result === "unauthorized" && s.stored) {
        s.stored = s.conversation = ""
        s.requests.push("")
        return
      }
      if (typeof result === "string") {
        s.status = "failed"
        return
      }
      s.newVisitor = s.conversation !== result.conversation
      s.stored = result.credential
      s.conversation = result.conversation
      if (s.newVisitor) {
        s.historyComplete = true
        s.actions.push("merge")
      }
      s.actions.push("socket")
      s.status = "success"
    },
  },
}).runs(({ initialize, respond }) => {
  const prior = initialize({ credential: "old", conversation: "A" }),
    next = respond({ credential: "new", conversation: "A" }),
    denied = respond("unauthorized")
  return {
    Resume: [
      [
        prior,
        next,
        { stored: "new", newVisitor: false, historyComplete: false, actions: ["socket"] },
      ],
    ],
    Rotate: [
      [
        prior,
        respond({ credential: "new", conversation: "B" }),
        {
          conversation: "B",
          newVisitor: true,
          historyComplete: true,
          actions: ["merge", "socket"],
        },
      ],
    ],
    Retired: [
      [
        prior,
        denied,
        next,
        { requests: ["old", ""], newVisitor: true, conversation: "A", stored: "new" },
      ],
    ],
    Denied: [
      [prior, denied, denied, { requests: ["old", ""], stored: "", actions: [], status: "failed" }],
    ],
    Missing: [[initialize(null), respond("missing"), { requests: [""], status: "failed" }]],
  }
})

cases("widget/typing", {
  initial: {
    typing: false,
    automated: false,
    bottom: true,
    agent: false,
    due: Infinity,
    scrolls: 0,
  },
  steps: {
    signal(s, at: number) {
      if (!s.typing && s.bottom && !s.agent) s.scrolls++
      s.typing = true
      s.due = at + 4
    },
    advance(s, at: number) {
      if (at >= s.due) {
        s.typing = false
        s.due = Infinity
      }
    },
    reply(s, source: "human" | "automated") {
      s.agent = true
      if (source === "human") {
        s.typing = false
        s.due = Infinity
      } else s.automated = false
    },
    startBot(s) {
      s.automated = true
    },
    scrollUp(s) {
      s.bottom = false
    },
  },
}).runs(({ signal, advance, reply, startBot, scrollUp }) => ({
  Renew: [
    [signal(0), { scrolls: 1, due: 4 }, signal(3), { scrolls: 1, due: 7 }],
    [advance(4), { typing: true }, advance(7), { typing: false }],
  ],
  Reply: [[signal(0), advance(1), reply("human"), { typing: false, due: Infinity }]],
  Mixed: [
    [signal(0), startBot(), { typing: true, automated: true }],
    [reply("automated"), { typing: true, automated: false }],
  ],
  Reading: [[scrollUp(), signal(0), { typing: true, scrolls: 0 }]],
}))

const uploads = {
  input: [] as string[],
  busy: false,
  error: false,
  waiting: [] as { file: string; at: number }[],
  active: [] as string[],
  refs: [] as string[],
  messages: [] as string[][],
  callbacks: 0,
}
function endUploads(s: typeof uploads, ok: boolean) {
  s.error = !ok
  s.busy = false
  s.input = []
  s.callbacks++
  if (ok) s.messages.push([...s.refs])
}
function startUploads(s: typeof uploads, now: number) {
  while (s.waiting.length && s.waiting[0]!.at <= now) s.active.push(s.waiting.shift()!.file)
}
cases("widget/uploads", {
  initial: uploads,
  steps: {
    select(s, files: string[]) {
      s.busy = true
      s.input = files
      s.refs = []
      if (files.some((f) => f.endsWith(".exe"))) {
        s.input = []
        s.busy = false
        s.error = true
        return
      }
      if (!files.length || files.length > 5) {
        endUploads(s, false)
        return
      }
      s.waiting = files.map((file, i) => ({ file, at: i * 500 }))
      startUploads(s, 0)
    },
    advance: startUploads,
    finish(s, { file, failed }: { file: string; failed?: boolean }) {
      if (!s.active.includes(file)) return
      s.active = s.active.filter((f) => f !== file)
      if (!failed) s.refs.push(file)
      if (s.busy && (failed || (!s.active.length && !s.waiting.length))) endUploads(s, !failed)
    },
  },
}).runs(({ select, advance, finish }) => ({
  Order: [
    [
      select(["A", "B"]),
      { active: ["A"], waiting: [{ file: "B", at: 500 }] },
      advance(500),
      { active: ["A", "B"] },
      finish({ file: "B" }),
      { refs: ["B"], messages: [], active: ["A"] },
    ],
    [finish({ file: "A" }), { messages: [["B", "A"]], input: [], busy: false }],
  ],
  Partial: [
    [
      select(["A", "B"]),
      advance(100),
      finish({ file: "A", failed: true }),
      { input: [], error: true, callbacks: 1, busy: false },
    ],
    [advance(501), finish({ file: "B" }), { refs: ["B"], messages: [], callbacks: 1 }],
  ],
  Type: [[select(["A", "B.exe"]), { error: true, active: [], waiting: [], callbacks: 0 }]],
  Count: [
    [select(["A", "B", "C", "D", "E", "F"]), { active: [], waiting: [], input: [], callbacks: 1 }],
  ],
}))

const login = {
  code: "",
  busy: false,
  requests: [] as string[],
  temporary: "",
  session: "",
  records: [] as string[],
  verifyError: "",
  lookupError: false,
  logs: 0,
  details: true,
  page: "code",
}
function verifyCode(s: typeof login) {
  if (s.busy || s.verifyError === "limit" || s.code.length !== 6) return
  s.busy = true
  s.requests.push(s.code)
}
cases("widget/verification", {
  initial: login,
  steps: {
    edit(s, code: string) {
      if (s.busy) return
      const digits = code.replace(/\D/g, "").slice(0, 6)
      if (s.verifyError !== "limit") s.verifyError = ""
      if (digits !== s.code) {
        s.code = digits
        verifyCode(s)
      }
    },
    submit: verifyCode,
    verify(s, result: "invalid" | "limit" | { session: string }) {
      if (typeof result === "string") {
        s.verifyError = result
        s.busy = false
      } else s.temporary = result.session
    },
    lookup(s, result: string[] | "error" | "exception") {
      s.busy = false
      if (result === "exception") s.logs++
      else if (result === "error" || !result.length) s.lookupError = true
      else {
        s.records = result
        s.session = s.temporary
        s.details = false
        s.page = "records"
      }
      s.temporary = ""
    },
    resend(s) {
      if (!s.busy && s.verifyError !== "limit") s.page = "request"
    },
  },
}).runs(({ edit, submit, verify, lookup, resend }) => {
  const full = edit("123456"),
    ok = verify({ session: "token" })
  return {
    Submit: [
      [edit("12345"), submit(), { requests: [] }],
      [full, ok, { busy: true, session: "", requests: ["123456"] }],
      [
        lookup(["A", "B"]),
        { session: "token", records: ["A", "B"], details: false, page: "records" },
      ],
    ],
    Empty: [
      [full, ok, lookup([]), { lookupError: true, details: true, session: "" }],
      [edit("12345"), { verifyError: "", lookupError: true }],
    ],
    Limit: [
      [
        full,
        verify("limit"),
        edit("654321"),
        resend(),
        { verifyError: "limit", requests: ["123456"], page: "code" },
      ],
    ],
  }
})
