import { suite } from "./suite.js"

export const { cases, examples } = suite()

cases("original/events/frames", {
  initial: { text: "", quoted: false },
  steps: {
    chunk(s, chunk: string) {
      const records = []
      for (const char of chunk) {
        if (s.quoted) {
          s.text += char
          s.quoted = false
        } else if (char === "\\") s.quoted = true
        else if (char === ";") {
          records.push({ _tag: "record", text: s.text })
          s.text = ""
        } else s.text += char
      }
      return records
    },
    end(s) {
      return s.text ? [{ _tag: "truncated" }] : []
    },
    reconnect(s) {
      s.text = ""
      s.quoted = false
    },
  },
}).runs(({ chunk, end }) => {
  const record = (text: string) => ({ _tag: "record", text })
  return {
    Split: [[chunk("A\\"), chunk(";B;"), { $outputs: [record("A;B")] }]],
    Empty: [[chunk(";;"), { $outputs: [record(""), record("")] }]],
    Escape: [[chunk("\\\\;"), { $outputs: [record("\\")] }]],
    Partial: [[chunk("A"), end(), { $outputs: [{ _tag: "truncated" }] }]],
    Dangling: [[chunk("\\"), end(), { text: "", $outputs: [] }]],
  }
})

cases("original/events/half-close", {
  initial: {
    queue: [] as string[],
    write: "open" as "open" | "finishing" | "closed",
    read: true,
    digest: "",
  },
  steps: {
    write(s, chunk: string) {
      if (s.write !== "open") return { _tag: "refused" }
      s.queue.push(chunk)
      return
    },
    finish(s) {
      s.write = s.queue.length ? "finishing" : "closed"
      if (!s.read && s.write === "closed") return { _tag: "release" }
      return
    },
    drain(s) {
      s.queue = []
      if (s.write === "finishing") {
        s.write = "closed"
        if (!s.read) return { _tag: "release" }
      }
      return
    },
    digest(s, value: string) {
      s.digest = value
      return { _tag: "digest", value }
    },
    peerEnd(s) {
      s.read = false
      return s.write === "closed" ? { _tag: "release" } : undefined
    },
  },
}).runs(({ write, finish, drain, digest, peerEnd }) => {
  const release = { _tag: "release" as const }
  return {
    Drain: [
      [
        write("A"),
        write("B"),
        finish(),
        write("C"),
        { queue: ["A", "B"], write: "finishing", $outputs: [{ _tag: "refused" }] },
      ],
      [drain(), { queue: [], write: "closed", read: true, $outputs: [] }],
      [digest("D"), peerEnd(), { $outputs: [{ _tag: "digest", value: "D" }, release] }],
    ],
    Reverse: [
      [
        write("A"),
        peerEnd(),
        { read: false, write: "open", $outputs: [] },
        finish(),
        drain(),
        { $outputs: [release] },
      ],
    ],
    Missing: [[finish(), drain(), peerEnd(), { digest: "", $outputs: [release] }]],
  }
})

const board = ["A", "B", "C", "D", "E"]
const journal = [
  { n: 10, add: "E" },
  { n: 11, add: "F" },
  { n: 12, rename: "F", name: "G" },
]
cases("original/events/journal", {
  initial: { snapshot: { board, through: 10 }, board: [] as string[], last: 0 },
  steps: {
    restore(s, through: number) {
      s.board = s.snapshot.board.slice()
      s.last = s.snapshot.through
      const notifications = []
      for (const event of journal) {
        if (event.n < s.snapshot.through || event.n > through) continue
        if (event.add) {
          s.board.push(event.add)
          notifications.push({ _tag: "insert", id: event.add })
        } else if (event.rename) {
          const i = s.board.indexOf(event.rename)
          if (i >= 0) s.board[i] = event.name
        }
        s.last = event.n
      }
      return notifications
    },
    save(s) {
      s.snapshot = { board: s.board.slice(), through: s.last }
    },
  },
}).runs(({ restore, save }) => {
  const restored = [...board, "E", "G"],
    notices = ["E", "F"].map((id) => ({ _tag: "insert", id }))
  return {
    Boundary: [[restore(12), { board: restored, $outputs: notices }]],
    Again: [[restore(12), save(), { last: 12 }, restore(12), { board: restored, $outputs: [] }]],
    Interrupt: [
      [
        restore(11),
        { board: [...board, "E", "F"], $outputs: notices },
        restore(12),
        { board: restored, $outputs: notices },
      ],
    ],
  }
})

cases("original/events/lanes", {
  initial: {
    tail: {} as Record<string, string>,
    next: {} as Record<string, string>,
    running: [] as string[],
    timers: [] as string[],
  },
  steps: {
    submit(s, id: string) {
      const account = id[0]!,
        tail = s.tail[account]
      if ((tail && s.running.includes(tail)) || (tail && Object.values(s.next).includes(tail)))
        s.next[tail] = id
      else s.running.push(id)
      s.tail[account] = id
    },
    settle(s, { id }: { id: string; result: "reject" | "fulfill" }) {
      s.running = s.running.filter((x) => x !== id)
      s.timers.push(id)
      if (s.next[id]) s.running.push(s.next[id])
      delete s.next[id]
    },
    evict(s, id: string) {
      if (s.timers.includes(id)) {
        delete s.tail[id[0]!]
        s.timers = s.timers.filter((t) => t !== id)
      }
    },
  },
}).runs(({ submit, settle, evict }) => ({
  Independent: [
    [submit("A1"), submit("A2"), submit("B1"), { running: ["A1", "B1"], next: { A1: "A2" } }],
  ],
  Failure: [
    [submit("A1"), submit("A2"), settle({ id: "A1", result: "reject" }), { running: ["A2"] }],
  ],
  Evict: [
    [
      submit("A1"),
      submit("A2"),
      settle({ id: "A1", result: "fulfill" }),
      { running: ["A2"], timers: ["A1"] },
    ],
    [evict("A1"), submit("A3"), { running: ["A2", "A3"] }],
  ],
}))

cases("original/events/readers", {
  initial: { entry: 0, downloads: 0, readers: {} as Record<string, number> },
  steps: {
    open(s, reader: string) {
      if (!s.entry) s.entry = ++s.downloads
      s.readers[reader] = s.entry
    },
    close(s, reader: string) {
      const id = s.readers[reader]
      delete s.readers[reader]
      if (id && id === s.entry && !Object.values(s.readers).includes(id)) {
        s.entry = 0
        return { _tag: "abort", id }
      }
      return
    },
    settle(s, { id, ok }: { id: number; ok: boolean }) {
      s.entry = 0
      const deliveries = []
      for (const [reader, key] of Object.entries(s.readers))
        if (key === id) {
          delete s.readers[reader]
          if (ok) deliveries.push({ _tag: "image", reader })
        }
      return deliveries
    },
  },
}).runs(({ open, close, settle }) => ({
  Share: [
    [
      open("A"),
      open("B"),
      close("A"),
      settle({ id: 1, ok: true }),
      { downloads: 1, $outputs: [{ _tag: "image", reader: "B" }] },
    ],
  ],
  Abort: [[open("A"), close("A"), { entry: 0, $outputs: [{ _tag: "abort", id: 1 }] }]],
  Reuse: [
    [open("A"), close("A"), open("B"), { downloads: 2, entry: 2 }],
    [settle({ id: 1, ok: false }), open("C"), { downloads: 3, readers: { B: 2, C: 3 } }],
  ],
}))

type Action = "remove" | "add" | "throw" | number
cases("original/events/subscribers", {
  initial: { value: 0, list: ["A", "B"] },
  steps: {
    publish(s, { value, action }: { value: number; action?: Action }) {
      const log = []
      s.value = value
      for (const listener of s.list.slice()) {
        log.push({ _tag: listener, value, current: s.value })
        if (listener !== "A") continue
        if (action === "throw") {
          log.push({ _tag: "error" })
          break
        }
        if (action === "remove") s.list = s.list.filter((id) => id !== "B")
        if (action === "add") s.list.push("C")
        if (typeof action === "number") {
          s.value = action
          for (const id of s.list) log.push({ _tag: id, value: action, current: s.value })
        }
      }
      return log
    },
  },
}).runs(({ publish }) => {
  const a = { _tag: "A", value: 1, current: 1 },
    b = { ...a, _tag: "B" },
    a2 = { _tag: "A", value: 2, current: 2 },
    b2 = { ...a2, _tag: "B" }
  const second = publish({ value: 2 })
  return {
    Nested: [
      [publish({ value: 1, action: 2 }), { value: 2, $outputs: [a, a2, b2, { ...b, current: 2 }] }],
    ],
    Remove: [[publish({ value: 1, action: "remove" }), second, { $outputs: [a, b, a2] }]],
    Add: [
      [
        publish({ value: 1, action: "add" }),
        second,
        { $outputs: [a, b, a2, b2, { ...a2, _tag: "C" }] },
      ],
    ],
    Throw: [
      [publish({ value: 1, action: "throw" }), { value: 1, $outputs: [a, { _tag: "error" }] }],
    ],
  }
})
