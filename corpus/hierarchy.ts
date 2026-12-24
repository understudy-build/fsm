import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Quote = { price: number; slot: number | null }
type Pickup = { store: string; time: string }
cases("original/hierarchy/checkout", {
  initial: {
    method: "delivery" as "delivery" | "pickup",
    screen: "address",
    address: "A",
    quote: null as Quote | null,
    pickup: null as Pickup | null,
  },
  steps: {
    select(s, method: "delivery" | "pickup") {
      s.method = method
      s.screen = method === "delivery" ? "address" : "store"
    },
    edit(s, address: string) {
      s.address = address
    },
    next(s) {
      if (s.quote) s.screen = "slots"
      else return { _tag: "lookup" as const, address: s.address }
      return
    },
    quoted(s, price: number) {
      s.quote = { price, slot: null }
      s.screen = "slots"
    },
    choose(s, slot: number) {
      if (s.quote) {
        s.quote.slot = slot
        s.screen = "review"
      }
    },
    collect(s, pickup: Pickup) {
      s.pickup = pickup
      s.screen = "review"
    },
    back(s) {
      s.screen = s.method === "delivery" ? "address" : "store"
    },
    submit(s) {
      if (s.screen !== "review") return
      if (s.method === "pickup" && s.pickup)
        return { _tag: "order" as const, method: s.method, ...s.pickup }
      if (s.method === "delivery" && s.quote)
        return { _tag: "order" as const, method: s.method, address: s.address, quote: s.quote }
      return
    },
  },
}).runs(({ select, edit, next, quoted, choose, collect, back, submit }) => ({
  Pickup: [
    [
      next(),
      quoted(10),
      select("pickup"),
      { $outputs: [{ _tag: "lookup", address: "A" }] },
      collect({ store: "B", time: "noon" }),
      submit(),
      { $outputs: [{ _tag: "order", method: "pickup", store: "B", time: "noon" }] },
    ],
  ],
  Return: [
    [
      next(),
      quoted(10),
      choose(1),
      select("pickup"),
      select("delivery"),
      next(),
      {
        screen: "slots",
        address: "A",
        quote: { price: 10, slot: 1 },
        $outputs: [{ _tag: "lookup", address: "A" }],
      },
    ],
  ],
  Address: [
    [
      next(),
      quoted(10),
      choose(1),
      back(),
      edit("C"),
      next(),
      choose(2),
      {
        screen: "review",
        address: "C",
        quote: { price: 10, slot: 2 },
        $outputs: [{ _tag: "lookup", address: "A" }],
      },
    ],
    [
      submit(),
      {
        $outputs: [
          { _tag: "order", method: "delivery", address: "C", quote: { price: 10, slot: 2 } },
        ],
      },
    ],
  ],
}))

cases("original/hierarchy/escape", {
  initial: {
    selected: true,
    value: "",
    draft: null as string | null,
    picker: null as "empty" | "highlighted" | null,
    help: false,
  },
  steps: {
    edit(s, draft: string) {
      s.draft = draft
    },
    pick(s, result: "empty" | "highlighted") {
      s.picker = result
    },
    help(s) {
      s.help = true
    },
    escape(s) {
      if (s.help) {
        s.help = false
        return
      }
      if (s.picker) {
        const consume = s.picker === "highlighted"
        s.picker = null
        if (consume) return
      }
      if (s.draft !== null) {
        s.draft = null
        return
      }
      s.selected = false
    },
    commit(s) {
      if (s.draft !== null) s.value = s.draft
      s.draft = null
      s.picker = null
      s.help = false
    },
  },
}).runs(({ edit, pick, help, escape, commit }) => ({
  Unwind: [
    [
      edit("=SUM"),
      pick("highlighted"),
      help(),
      escape(),
      { help: false, picker: "highlighted" },
      escape(),
      { picker: null, draft: "=SUM" },
    ],
    [escape(), { draft: null, selected: true }],
  ],
  Empty: [[edit("=xyz"), pick("empty"), escape(), { draft: null, picker: null }]],
  Sheet: [[edit("=1"), commit(), escape(), { selected: false, value: "=1" }]],
}))

cases("original/hierarchy/exam", {
  initial: {
    minute: 0,
    section: null as number | null,
    deadline: 30,
    screen: "reading",
    overlay: false,
  },
  steps: {
    advance(s, minute: number) {
      s.minute = minute
      if (s.section !== null && minute >= s.section) {
        s.screen = "next"
        s.section = null
      }
      if (minute >= s.deadline) {
        s.screen = "submitted"
        s.overlay = false
        s.section = null
      }
    },
    listen(s) {
      s.screen = "audio"
      s.section = s.minute + 5
    },
    finishAudio(s) {
      s.screen = "questions"
    },
    open(s) {
      s.overlay = true
      s.section = null
    },
    close(s) {
      if (!s.overlay) return
      s.overlay = false
      if (s.screen === "audio" || s.screen === "questions") s.section = s.minute + 5
    },
  },
}).runs(({ advance, listen, finishAudio, open, close }) => ({
  Normal: [
    [
      advance(4),
      listen(),
      advance(7),
      finishAudio(),
      { screen: "questions", minute: 7, section: 9 },
      advance(9),
      { screen: "next" },
    ],
  ],
  Help: [
    [
      advance(4),
      listen(),
      advance(8),
      open(),
      advance(9),
      close(),
      { screen: "audio", section: 14 },
    ],
  ],
  Exam: [
    [
      advance(27),
      listen(),
      advance(29),
      open(),
      advance(30),
      close(),
      { overlay: false, screen: "submitted", section: null },
    ],
  ],
}))

type Range = "low" | "high"
type Reading = { range: Range; zero: number; reference: number }
function calibration() {
  return { range: "low" as Range, zero: null as number | null, reference: null as number | null }
}
cases("original/hierarchy/instrument", {
  initial: {
    draft: calibration(),
    screen: "zero",
    writes: [] as Reading[],
  },
  steps: {
    begin(s) {
      s.draft = calibration()
      s.screen = "zero"
    },
    zero(s, n: number) {
      s.draft.zero = n
      s.screen = "reference"
    },
    reference(s, n: number) {
      s.draft.reference = n
      s.screen = "review"
    },
    change(s, range: Range) {
      s.draft.range = range
      s.draft.reference = null
      s.screen = s.draft.zero === null ? "zero" : "reference"
    },
    confirm(s) {
      const { range, zero, reference } = s.draft
      if (zero !== null && reference !== null) {
        s.writes.push({ range, zero, reference })
        s.screen = "weighing"
      }
    },
    cancel(s) {
      s.draft = calibration()
      s.screen = "weighing"
    },
  },
}).runs(({ begin, zero, reference, change, confirm, cancel }) => ({
  Normal: [
    [
      zero(2),
      reference(102),
      confirm(),
      { writes: [{ range: "low", zero: 2, reference: 102 }], screen: "weighing" },
    ],
  ],
  Mixed: [
    [
      zero(2),
      change("high"),
      reference(920),
      { draft: { range: "high", zero: 2, reference: 920 }, screen: "review", writes: [] },
    ],
    [confirm(), { writes: [{ range: "high", zero: 2, reference: 920 }] }],
  ],
  Cancel: [
    [
      zero(2),
      reference(102),
      cancel(),
      begin(),
      { screen: "zero", draft: { range: "low", zero: null, reference: null }, writes: [] },
    ],
  ],
}))

type Player = "lesson" | "example"
cases("original/hierarchy/narration", {
  initial: {
    lesson: 20,
    example: 0,
    playing: "lesson" as Player | null,
    definition: null as { resume: boolean } | null,
    call: null as { player: Player; position: number } | null,
  },
  steps: {
    open(s) {
      s.definition = { resume: s.playing === "lesson" }
      s.playing = null
    },
    play(s) {
      s.playing = "example"
      s.example = 0
    },
    tick(s, seconds: number) {
      if (s.playing) s[s.playing] += seconds
    },
    ring(s) {
      if (s.playing) s.call = { player: s.playing, position: s[s.playing] }
      s.playing = null
    },
    dismiss(s) {
      s.playing = s.definition?.resume ? "lesson" : null
      s.definition = null
    },
    end(s) {
      if (s.call && (s.call.player === "lesson" || s.definition)) {
        s.playing = s.call.player
        s[s.playing] = s.call.position
      }
      s.call = null
    },
    pause(s) {
      s.playing = null
    },
  },
}).runs(({ open, play, tick, ring, dismiss, end, pause }) => ({
  Example: [
    [open(), play(), tick(3), ring(), end(), { playing: "example", example: 3, lesson: 20 }],
    [dismiss(), { playing: "lesson", lesson: 20 }],
  ],
  Paused: [[pause(), open(), dismiss(), { playing: null }]],
  Overlap: [
    [
      open(),
      play(),
      ring(),
      dismiss(),
      { playing: "lesson", call: { player: "example", position: 0 } },
    ],
    [end(), { playing: "lesson", definition: null, call: null }],
  ],
}))

// Use a short production so the second Next crosses the first act boundary.
const cueCounts = [2, 3]
type Cue = { act: number; cue: number }
const house = { caption: null as Cue | null, bus: null as number | null, backdrop: "house" }
const consoleState = { ...house, allocated: 0, closed: [] as number[] }
function cue(s: typeof consoleState, caption: Cue) {
  s.caption = caption
  return s.bus === null ? [] : [{ _tag: "play", bus: s.bus, caption }]
}
function startAct(s: typeof consoleState, act: number) {
  if (s.bus !== null) s.closed.push(s.bus)
  s.bus = ++s.allocated
  s.backdrop = "act " + act
  return cue(s, { act, cue: 1 })
}
cases("original/hierarchy/rehearsal", {
  initial: consoleState,
  steps: {
    start: startAct,
    next(s) {
      if (!s.caption) return
      const { act, cue: n } = s.caption
      if (n === cueCounts[act - 1]) {
        if (cueCounts[act] === undefined) return
        return startAct(s, act + 1)
      }
      return cue(s, { act, cue: n + 1 })
    },
    rehearse: cue,
    stop(s) {
      if (s.bus !== null) s.closed.push(s.bus)
      Object.assign(s, house)
    },
  },
}).runs(({ start, next, rehearse, stop }) => ({
  Sequence: [
    [
      start(1),
      {
        bus: 1,
        backdrop: "act 1",
        $outputs: [{ _tag: "play", bus: 1, caption: { act: 1, cue: 1 } }],
      },
      next(),
      {
        bus: 1,
        backdrop: "act 1",
        $outputs: [{ _tag: "play", bus: 1, caption: { act: 1, cue: 2 } }],
      },
    ],
  ],
  Boundary: [
    [
      start(1),
      next(),
      next(),
      { closed: [1], caption: { act: 2, cue: 1 }, bus: 2, backdrop: "act 2" },
    ],
  ],
  Jump: [
    [
      rehearse({ act: 2, cue: 3 }),
      { caption: { act: 2, cue: 3 }, backdrop: "house", bus: null, $outputs: [] },
    ],
  ],
  Cross: [
    [
      start(1),
      { bus: 1 },
      rehearse({ act: 2, cue: 3 }),
      { backdrop: "act 1", $outputs: [{ _tag: "play", bus: 1, caption: { act: 2, cue: 3 } }] },
      stop(),
      { ...house, closed: [1] },
    ],
  ],
}))

const field = { project: "A", section: "budget", item: "equipment", line: 3, field: "amount" }
const application = {
  account: "first",
  screen: "application",
  path: field as typeof field | null,
  interrupted: null as typeof field | null,
  drafts: {} as Record<string, number>,
}
function restore(s: typeof application, account: string) {
  s.account = account
  s.path = s.interrupted
  s.interrupted = null
  s.screen = "application"
}
cases("original/hierarchy/renewal", {
  initial: application,
  steps: {
    edit(s, amount: number) {
      if (s.path) s.drafts[s.path.project] = amount
    },
    expire(s) {
      s.interrupted = s.path
      s.path = null
      s.screen = "sign-in"
    },
    password(s, result: "challenge" | { account: string }) {
      if (result === "challenge") s.screen = "code"
      else restore(s, result.account)
    },
    code(s, account: string | null) {
      if (account) restore(s, account)
    },
    cancel(s) {
      s.interrupted = null
      s.screen = "list"
    },
  },
}).runs(({ edit, expire, password, code, cancel }) => ({
  Deep: [
    [
      edit(80),
      expire(),
      password("challenge"),
      { screen: "code", drafts: { A: 80 }, interrupted: field },
    ],
    [
      code(null),
      { screen: "code", interrupted: field },
      code("first"),
      { path: field, screen: "application", drafts: { A: 80 }, interrupted: null },
    ],
  ],
  Cancel: [
    [expire(), password("challenge"), cancel(), { screen: "list", path: null, interrupted: null }],
  ],
  Switch: [
    [
      edit(80),
      expire(),
      password({ account: "second" }),
      { screen: "application", path: field, account: "second", drafts: { A: 80 } },
    ],
  ],
}))

type Path = { folder: string; doc: string; tab: string }
const comments = { folder: "a", doc: "X", tab: "comments" }
const details = { folder: "b", doc: "Y", tab: "details" }
cases("original/hierarchy/workspace", {
  initial: {
    workspace: "A",
    listing: { A: { a: ["X"] }, B: { b: ["Y"] } } as Record<string, Record<string, string[]>>,
    sidebar: null as Path | null,
    saved: {} as Record<string, Path>,
    view: "overview",
  },
  steps: {
    open(s, path: Path) {
      s.sidebar = path
      s.view = "document"
    },
    switchTo(s, id: string) {
      if (s.sidebar) s.saved[s.workspace] = s.sidebar
      s.workspace = id
      const path = s.saved[id]
      const docs = path && s.listing[id]?.[path.folder]
      s.sidebar = path && docs ? path : null
      s.view = !docs ? "overview" : docs.includes(path.doc) ? "document" : "folder"
    },
    remove(s, { workspace, folder, doc }: { workspace: string; folder: string; doc?: string }) {
      const files = s.listing[workspace]!
      if (doc) files[folder] = files[folder]!.filter((id) => id !== doc)
      else delete files[folder]
    },
    back(s) {
      s.view = "folder"
    },
  },
}).runs(({ open, switchTo, remove, back }) => ({
  Separate: [
    [
      open(comments),
      switchTo("B"),
      open(details),
      switchTo("A"),
      { view: "document", sidebar: comments, saved: { A: comments, B: details } },
    ],
  ],
  Deleted: [
    [
      open(comments),
      switchTo("B"),
      remove({ workspace: "A", folder: "a", doc: "X" }),
      switchTo("A"),
      { view: "folder", sidebar: comments },
    ],
  ],
  Back: [
    [open(comments), back(), switchTo("B"), switchTo("A"), { view: "document", sidebar: comments }],
  ],
  Missing: [
    [
      open(comments),
      switchTo("B"),
      remove({ workspace: "A", folder: "a" }),
      switchTo("A"),
      { view: "overview", sidebar: null },
    ],
  ],
}))
