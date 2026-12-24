import { desk } from "../examples/quote.js"
import { suite } from "./suite.js"

export const { cases, example, examples } = suite()

example("original/semantics/quote", desk).runs(() => {
  const quote = { type: "quote", data: { amount: 8 } } as const
  const timeout = { type: "timeout" } as const
  const checkout = { type: "checkout" } as const
  return {
    Early: [[quote, checkout, { receipt: 8 }]],
    "Timer first": [[timeout, quote, { price: 12 }]],
    "Quote first": [[quote, timeout, { price: 8 }]],
    Late: [[timeout, checkout, quote, { receipt: 12 }]],
  }
})

type Resource = "subscription" | "timer" | "window"
cases("original/semantics/broadcast", {
  initial: {
    closed: false,
    subscription: true,
    timer: true,
    window: true,
    queue: [] as string[],
    line: "last",
  },
  steps: {
    end(s, failure?: Resource) {
      s.closed = true
      for (const name of ["subscription", "timer", "window"] as const) {
        if (failure === name) return { _tag: "warning", name }
        s[name] = false
      }
      return
    },
    caption(s, text: string) {
      if (s.subscription) s.queue.push(text)
    },
    tick(s) {
      if (s.timer && s.queue.length) s.line = s.queue.shift()!
    },
  },
}).runs(({ end, caption, tick }) => ({
  Done: [[end(), caption("new"), { window: false, queue: [] }]],
  First: [
    [
      end("subscription"),
      {
        closed: true,
        timer: true,
        window: true,
        $outputs: [{ _tag: "warning", name: "subscription" }],
      },
    ],
    [caption("new"), tick(), { closed: true, line: "new" }],
  ],
  Middle: [
    [
      caption("old"),
      end("timer"),
      caption("new"),
      tick(),
      { subscription: false, line: "old", queue: [] },
    ],
  ],
  Last: [[end("window"), { window: true, line: "last", timer: false, subscription: false }]],
}))

const proof = { pane: false, overlay: false, enabled: false, cache: "", image: "" }
function ready(s: typeof proof, image: string) {
  s.image = image
  s.cache = image
  s.overlay = false
  s.enabled = true
}
cases("original/semantics/cached-proof", {
  initial: proof,
  steps: {
    open(s, cached?: string) {
      s.pane = true
      s.enabled = false
      if (cached || s.cache) ready(s, cached || s.cache)
      s.overlay = true
    },
    ready,
    print(s) {
      if (s.enabled && !s.overlay && s.pane) return { _tag: "print", image: s.image }
      return
    },
    close(s) {
      s.overlay = false
      s.pane = false
      s.image = ""
    },
  },
}).runs(({ open, ready, print, close }) => ({
  Cold: [
    [open(), { overlay: true, image: "", enabled: false }],
    [ready("P"), print(), { overlay: false, $outputs: [{ _tag: "print", image: "P" }] }],
  ],
  Warm: [
    [open("P"), { image: "P", enabled: true, overlay: true }],
    [print(), { $outputs: [] }],
  ],
  Reopen: [[open(), ready("P"), close(), open(), { image: "P", overlay: true }]],
}))

type Command = { coin: number } | { dispense: number }
cases("original/semantics/change", {
  initial: { balance: 0, queue: [] as Command[] },
  steps: {
    coin(s, coin: number) {
      s.queue.push({ coin })
    },
    process(s, limit: number = Infinity) {
      const outputs = []
      while (s.queue.length && limit-- > 0) {
        const command = s.queue.shift()!
        if ("coin" in command) {
          s.balance += command.coin
          if (s.balance >= 5) s.queue.push({ dispense: s.balance })
        } else {
          outputs.push({ _tag: "order", change: command.dispense - 5 })
          s.balance = 0
        }
      }
      return outputs
    },
  },
}).runs(({ coin, process }) => {
  const exact = { _tag: "order", change: 0 },
    extra = { _tag: "order", change: 2 }
  return {
    Separate: [[coin(5), process(), coin(2), process(), { balance: 2, $outputs: [exact] }]],
    Burst: [
      [coin(5), coin(2), process(1), { queue: [{ coin: 2 }, { dispense: 5 }] }],
      [process(), { balance: 0, $outputs: [exact, extra] }],
    ],
    Combine: [[coin(3), coin(4), process(), { balance: 0, $outputs: [extra] }]],
  }
})

type Edit = { cell: string } | { text: string }
cases("original/semantics/deferred", {
  initial: { target: "A", focus: "", queue: [] as Edit[], writes: {} as Record<string, string> },
  steps: {
    select(s, cell: string) {
      s.queue = s.queue.filter((c) => "text" in c)
      s.queue.push({ cell })
    },
    type(s, text: string) {
      s.queue.push({ text })
    },
    open(s, book: string) {
      s.target = book
    },
    loaded(s, book: string) {
      if (s.target !== book) return
      s.focus = "A1"
      for (const action of s.queue.splice(0))
        if ("cell" in action) s.focus = action.cell
        else s.writes[book + ":" + s.focus] = action.text
    },
    close(s) {
      s.target = ""
      s.queue = []
    },
  },
}).runs(({ select, type, open, loaded, close }) => ({
  Ordered: [[select("C3"), type("blue"), loaded("A"), { writes: { "A:C3": "blue" } }]],
  Coalesce: [
    [
      select("C3"),
      type("blue"),
      select("D4"),
      loaded("A"),
      { writes: { "A:A1": "blue" }, focus: "D4" },
    ],
  ],
  Retarget: [
    [
      select("C3"),
      type("blue"),
      open("B"),
      loaded("A"),
      { writes: {} },
      loaded("B"),
      { writes: { "B:C3": "blue" } },
    ],
  ],
  Close: [[type("x"), close(), open("A"), loaded("A"), { queue: [], writes: {} }]],
}))

const kiosk = { video: "", deadline: 0 }
function back(s: typeof kiosk) {
  s.video = ""
  s.deadline = 0
}
cases("original/semantics/exhibit", {
  initial: kiosk,
  steps: {
    choose(s, { id, at }: { id: string; at: number }) {
      if (!s.video) s.deadline = at + 60
      s.video = id
      return { _tag: "play", id, position: 0 }
    },
    back,
    tick(s, t: number) {
      if (s.video && t >= s.deadline) back(s)
    },
  },
}).runs(({ choose, back, tick }) => {
  const start = choose({ id: "A", at: 0 }),
    replace = choose({ id: "B", at: 55 })
  return {
    Idle: [[start, tick(59), { video: "A" }, tick(60), { video: "" }]],
    Restart: [
      [
        start,
        { video: "A" },
        choose({ id: "A", at: 55 }),
        { $outputs: [{ _tag: "play", id: "A", position: 0 }] },
      ],
      [tick(60), { video: "" }],
    ],
    Replace: [[start, replace, { video: "B" }, tick(60), { video: "" }]],
    Exit: [
      [start, back(), replace, tick(60), { video: "B", deadline: 115 }, tick(115), { video: "" }],
    ],
  }
})

cases("original/semantics/fare", {
  initial: { stamps: 9, first: "loyalty" as "fare" | "loyalty" },
  steps: {
    mount(s, { first, stamps = 9 }: { first: "fare" | "loyalty"; stamps?: number }) {
      s.first = first
      s.stamps = stamps
    },
    scan(s) {
      if (s.first === "loyalty") s.stamps++
      const price = s.stamps >= 10 ? 0 : 3
      if (!price) s.stamps -= 10
      if (s.first === "fare") s.stamps++
      return { _tag: "receipt", price, stamps: s.stamps }
    },
  },
}).runs(({ mount, scan }) => {
  const receipt = (price: number, stamps: number) => ({
    $outputs: [{ _tag: "receipt" as const, price, stamps }],
  })
  return {
    "Loyalty first": [[mount({ first: "loyalty" }), scan(), receipt(0, 0)]],
    "Fare first": [
      [mount({ first: "fare" }), scan(), receipt(3, 10)],
      [scan(), receipt(0, 1)],
    ],
    Away: [
      [
        mount({ first: "fare", stamps: 2 }),
        scan(),
        receipt(3, 3),
        mount({ first: "loyalty", stamps: 2 }),
        scan(),
        receipt(3, 3),
      ],
    ],
  }
})

cases("original/semantics/handoff", {
  initial: { saved: "A", temporary: "" },
  steps: {
    choose(s, id: string) {
      s.temporary = id
    },
    save(s) {
      s.saved = s.temporary || s.saved
    },
    dispatch(s, source: "toolbar" | "keyboard") {
      const capture = source === "toolbar" ? s.temporary : ""
      s.temporary = ""
      return { _tag: "order", address: capture || s.saved }
    },
  },
}).runs(({ choose, save, dispatch }) => {
  const order = (address: string) => ({
    temporary: "",
    $outputs: [{ _tag: "order" as const, address }],
  })
  return {
    Toolbar: [[choose("B"), dispatch("toolbar"), order("B")]],
    Shortcut: [[choose("B"), dispatch("keyboard"), order("A")]],
    Saved: [[choose("B"), save(), dispatch("keyboard"), order("B")]],
    Default: [[dispatch("toolbar"), order("A"), dispatch("keyboard"), order("A")]],
  }
})

cases("original/semantics/launch", {
  initial: { splash: true, files: [] as string[], active: "" },
  steps: {
    open(s, id: string) {
      if (!s.files.includes(id)) s.files.push(id)
      s.active = id
    },
    restore(s, id?: string) {
      if (id) {
        s.files = [id]
        s.active = id
      }
      s.splash = false
    },
  },
}).runs(({ open, restore }) => ({
  After: [[restore("A"), open("B"), { files: ["A", "B"], active: "B", splash: false }]],
  During: [[open("B"), restore("A"), { files: ["A"], active: "A", splash: false }]],
  Failure: [[open("B"), restore(), { files: ["B"], active: "B", splash: false }]],
  Empty: [[restore(), { files: [], active: "", splash: false }]],
}))

cases("original/semantics/layout", {
  initial: { width: 0, toolbar: 160, pending: false },
  steps: {
    resize(s, width: number) {
      s.width = width
      s.pending = true
    },
    measure(s, count: number) {
      const out = []
      while (s.pending && count-- > 0) {
        const next = s.width < s.toolbar ? 80 : 160
        s.pending = next !== s.toolbar
        if (s.pending) {
          s.toolbar = next
          out.push({ _tag: "width", value: next })
        }
      }
      return out
    },
  },
}).runs(({ resize, measure }) => ({
  Wide: [[resize(160), measure(1), { pending: false, toolbar: 160 }]],
  Narrow: [[resize(70), measure(2), { pending: false, toolbar: 80 }]],
  Cycle: [
    [
      resize(120),
      measure(4),
      { pending: true, $outputs: [80, 160, 80, 160].map((value) => ({ _tag: "width", value })) },
    ],
    [resize(180), measure(1), { pending: false, toolbar: 160, $outputs: [] }],
  ],
}))

cases("original/semantics/portrait", {
  initial: {
    person: "A",
    worker: true,
    queued: "",
    saved: {} as Record<string, string>,
    preview: "",
  },
  steps: {
    finish(s, image: string) {
      if (s.worker) s.queued = image
      s.worker = false
    },
    close(s) {
      s.person = ""
      s.worker = false
    },
    open(s, id: string) {
      s.person = id
    },
    deliver(s) {
      const image = s.queued
      s.queued = ""
      if (s.person && image) {
        s.saved[s.person] = image
        s.preview = image
      }
    },
  },
}).runs(({ finish, close, open, deliver }) => ({
  Confirm: [[finish("crop"), deliver(), { saved: { A: "crop" }, preview: "crop" }]],
  Exit: [[finish("crop"), close(), deliver(), { saved: {} }]],
  Replace: [
    [finish("crop"), close(), open("B"), deliver(), { saved: { B: "crop" }, preview: "crop" }],
  ],
  Cancel: [[close(), open("B"), { worker: false, queued: "", saved: {} }]],
}))

type Return = { days: number; damaged: boolean; stock: boolean; gift: boolean }
cases("original/semantics/returns", {
  initial: { proposal: "", reserved: false },
  steps: {
    scan(s, { days, damaged, stock, gift }: Return) {
      s.proposal =
        days > 30 ? "credit" : damaged && stock ? "exchange" : gift ? "voucher" : "refund"
      s.reserved = s.proposal === "exchange"
    },
    decline(s) {
      s.proposal = ""
      s.reserved = false
    },
  },
}).runs(({ scan, decline }) => {
  const gift = { days: 30, damaged: true, stock: true, gift: true }
  return {
    Overlap: [[scan({ ...gift, days: 31 }), { proposal: "credit", reserved: false }]],
    Boundary: [
      [scan(gift), { proposal: "exchange", reserved: true }],
      [decline(), { proposal: "", reserved: false }],
    ],
    Stock: [[scan({ ...gift, stock: false }), { proposal: "voucher", reserved: false }]],
    Ordinary: [
      [scan({ days: 10, damaged: false, gift: false, stock: true }), { proposal: "refund" }],
    ],
  }
})

cases("original/semantics/scanner", {
  initial: { occupied: true, selected: "A", connected: "A", error: "", pending: false },
  steps: {
    select(s, id: string) {
      s.selected = id
      s.connected = ""
      s.error = ""
      s.pending = true
    },
    release(s) {
      s.occupied = false
    },
    acquire(s) {
      if (!s.pending) return
      s.pending = false
      if (s.occupied) s.error = "busy"
      else {
        s.connected = s.selected
        s.occupied = true
        s.error = ""
      }
    },
    retry(s) {
      s.pending = true
    },
  },
}).runs(({ select, release, acquire, retry }) => ({
  "Release first": [[select("B"), release(), acquire(), { connected: "B", error: "" }]],
  "Acquire first": [
    [select("B"), acquire(), { selected: "B", connected: "", error: "busy" }],
    [release(), { occupied: false, error: "busy", connected: "" }],
  ],
  Retry: [[select("B"), acquire(), release(), retry(), acquire(), { connected: "B", error: "" }]],
}))

cases("original/semantics/scoreboard", {
  initial: {
    score: 9,
    board: 9,
    stopped: false,
    snapshot: [] as string[],
    archive: [] as number[],
  },
  steps: {
    score(s, n: number) {
      if (!s.stopped) {
        s.score = n
        s.snapshot = ["board", "archive"]
        if (n >= 11) s.stopped = true
      }
    },
    finish(s) {
      for (const id of s.snapshot.splice(0))
        if (id === "board") s.board = s.score
        else s.archive.push(s.score)
    },
    stop(s) {
      s.stopped = true
    },
  },
}).runs(({ score, finish, stop }) => ({
  Ordinary: [[score(10), finish(), { board: 10, archive: [10], stopped: false }]],
  Win: [
    [score(11), { stopped: true, board: 9 }],
    [finish(), score(12), finish(), { board: 11, score: 11, archive: [11] }],
  ],
  Manual: [[stop(), score(11), finish(), { stopped: true, board: 9, archive: [] }]],
}))

cases("original/semantics/shortcut", {
  initial: { quantity: 4, input: 4, editing: true, error: false },
  steps: {
    type(s, n: number) {
      s.input = n
    },
    enter(s) {
      if (s.editing && s.input !== s.quantity) {
        if (Number.isInteger(s.input) && s.input > 0) {
          s.quantity = s.input
          s.editing = false
          return
        }
        s.error = true
      }
      return { _tag: "invoice", quantity: s.quantity }
    },
  },
}).runs(({ type, enter }) => ({
  Changed: [
    [type(6), enter(), { quantity: 6, editing: false, $outputs: [] }],
    [enter(), { $outputs: [{ _tag: "invoice", quantity: 6 }] }],
  ],
  Invalid: [[type(0), enter(), { error: true, $outputs: [{ _tag: "invoice", quantity: 4 }] }]],
  Same: [[enter(), { $outputs: [{ _tag: "invoice", quantity: 4 }] }]],
}))
