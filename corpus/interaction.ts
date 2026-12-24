import { suite } from "./suite.js"

export const { cases, examples } = suite()

cases("original/interaction/composition", {
  initial: {
    composing: false,
    open: true,
    draft: "",
    now: 0,
    due: null as number | null,
    commands: ["A", "B"],
    highlight: "A" as string | null,
  },
  steps: {
    begin(s) {
      s.composing = true
    },
    type(s, text: string) {
      s.draft = text
      if (!s.composing) s.due = s.now + 120
    },
    end(s, text: string) {
      s.composing = false
      s.draft = text
      s.due = s.now + 120
    },
    advance(s, ms: number) {
      s.now += ms
      if (s.due === null || s.due > s.now) return
      s.due = null
      s.highlight = s.commands.find((command) => command.includes(s.draft)) ?? null
    },
    key(s, key: "Enter" | "Escape") {
      if (s.composing || !s.open) return
      if (key === "Escape") {
        s.open = false
        return
      }
      if (!s.highlight) return
      s.open = false
      return { _tag: "run", command: s.highlight }
    },
  },
}).runs(({ begin, type, end, advance, key }) => ({
  Confirm: [
    [begin(), type("B"), key("Enter"), { highlight: "A", open: true, $outputs: [] }],
    [
      end("B"),
      advance(120),
      key("Enter"),
      { open: false, $outputs: [{ _tag: "run", command: "B" }] },
    ],
  ],
  Reverse: [
    [
      begin(),
      type("B"),
      end("B"),
      key("Enter"),
      { draft: "B", open: false, $outputs: [{ _tag: "run", command: "A" }] },
    ],
  ],
  "Old timer": [
    [type("A"), advance(50), begin(), type("B"), advance(70), { highlight: "B", composing: true }],
  ],
}))

cases("original/interaction/edit-history", {
  initial: {
    snapshots: [""],
    cursor: 0,
    saved: 0,
    stored: "",
    now: 0,
    typedAt: null as number | null,
  },
  steps: {
    input(s, { text, paste }: { text: string; paste?: boolean }) {
      s.snapshots.length = s.cursor + 1
      const next = s.snapshots[s.cursor]! + text
      if (!paste && s.typedAt !== null && s.now - s.typedAt <= 400) s.snapshots[s.cursor] = next
      else {
        s.snapshots.push(next)
        s.cursor++
      }
      s.typedAt = paste ? null : s.now
    },
    move(s, direction: "undo" | "redo") {
      s.cursor = Math.min(
        s.snapshots.length - 1,
        Math.max(0, s.cursor + (direction === "undo" ? -1 : 1)),
      )
      s.typedAt = null
    },
    save(s) {
      s.saved = s.cursor
      s.stored = s.snapshots[s.cursor]!
    },
    advance(s, ms: number) {
      s.now += ms
    },
  },
}).runs(({ input, move, save, advance }) => {
  const a = input({ text: "a" }),
    b = input({ text: "b" }),
    undo = move("undo")
  return {
    Group: [
      [
        a,
        advance(200),
        b,
        advance(200),
        input({ text: "c" }),
        undo,
        { cursor: 0, snapshots: ["", "abc"] },
      ],
    ],
    Saved: [
      [a, save(), advance(100), b, { cursor: 1, saved: 1, stored: "a", snapshots: ["", "ab"] }],
    ],
    Branch: [
      [
        input({ text: "A", paste: true }),
        save(),
        undo,
        input({ text: "B", paste: true }),
        { cursor: 1, saved: 1, stored: "A", snapshots: ["", "B"] },
      ],
    ],
    Break: [[a, advance(401), b, undo, { cursor: 1, snapshots: ["", "a", "ab"] }]],
  }
})

type Layer = { id: string; first: string; opener: string | null }
type Overlay = {
  focus: string | null
  stack: Layer[]
  exiting: (Layer & { due: number })[]
  connected: string[]
  now: number
}
const page: Overlay = {
  focus: "page button",
  stack: [],
  exiting: [],
  connected: ["page button"],
  now: 0,
}
function close(s: Overlay, id: string) {
  const index = s.stack.findIndex((layer) => layer.id === id)
  if (index === -1) return
  const layer = s.stack.splice(index, 1)[0]!
  s.exiting.push({ ...layer, due: s.now + 150 })
}
function detach(s: Overlay, element: string) {
  s.connected = s.connected.filter((name) => name !== element)
  if (s.focus === element) s.focus = null
}
cases("original/interaction/focus", {
  initial: page,
  steps: {
    open(s, { id, first }: { id: string; first: string }) {
      s.stack.push({ id, first, opener: s.focus })
      s.connected.push(first)
      s.focus = first
    },
    escape(s) {
      const top = s.stack.at(-1)
      if (top) close(s, top.id)
    },
    remove(s, element: string) {
      detach(s, element)
    },
    advance(s, ms: number) {
      s.now += ms
      while (s.exiting[0] && s.exiting[0].due <= s.now) {
        const layer = s.exiting.shift()!
        detach(s, layer.first)
        if (layer.opener && s.connected.includes(layer.opener)) s.focus = layer.opener
      }
    },
    traverse(s) {
      const top = s.stack.at(-1)
      if (top && s.focus !== top.first) s.focus = top.first
    },
  },
}).runs(({ open, escape, remove, advance, traverse }) => {
  const panel = open({ id: "panel", first: "picker button" })
  const picker = open({ id: "picker", first: "date" })
  const exit = advance(150)
  return {
    Nested: [
      [panel, picker, escape(), exit, { focus: "picker button" }],
      [escape(), exit, { focus: "page button" }],
    ],
    Replace: [
      [panel, picker, escape(), open({ id: "other", first: "name" }), { focus: "name" }],
      [exit, { focus: "picker button" }, traverse(), { focus: "name" }],
    ],
    Gone: [[panel, escape(), remove("page button"), exit, { focus: null, connected: [] }]],
  }
})

type Segment = [number, number]
type Player = {
  segments: Segment[]
  thumb: number
  decoder: number
  wanted: boolean
  playing: boolean
  fetching: boolean
  pending: number[]
}
const player: Player = {
  segments: [
    [0, 10],
    [20, 30],
  ],
  thumb: 4,
  decoder: 4,
  wanted: false,
  playing: false,
  fetching: false,
  pending: [],
}
function land(s: Player, target: number) {
  s.fetching = false
  s.decoder = s.thumb = target
  s.playing = s.wanted
}
cases("original/interaction/gaps", {
  initial: player,
  steps: {
    play(s) {
      s.wanted = true
      if (!s.fetching) s.playing = true
    },
    pause(s) {
      s.playing = s.wanted = false
    },
    seek(s, target: number) {
      s.thumb = target
      s.playing = false
      if (s.segments.some(([start, end]) => start <= target && target < end)) {
        land(s, target)
        return
      }
      s.fetching = true
      s.pending.push(target)
      return { _tag: "fetch", target }
    },
    deliver(s, segment: Segment | null) {
      const target = s.pending.shift()
      if (target === undefined) return
      if (!segment) {
        s.fetching = false
        return { _tag: "unavailable" }
      }
      s.segments.push(segment)
      land(s, target)
      return
    },
  },
}).runs(({ play, seek, pause, deliver }) => ({
  Pause: [
    [
      play(),
      seek(12),
      pause(),
      deliver([10, 20]),
      { decoder: 12, thumb: 12, playing: false, wanted: false },
    ],
  ],
  Supersede: [
    [play(), seek(12), seek(24), { decoder: 24, thumb: 24, playing: true, pending: [12] }],
    [deliver([10, 20]), { decoder: 12, thumb: 12, playing: true }],
  ],
  Boundary: [
    [
      seek(10),
      deliver(null),
      {
        decoder: 4,
        thumb: 10,
        fetching: false,
        $outputs: [{ _tag: "fetch", target: 10 }, { _tag: "unavailable" }],
      },
    ],
  ],
}))

type Point = { x: number; y: number }
type Contact = { origin: Point; ghost: Point | null }
cases("original/interaction/gesture", {
  initial: {
    pin: { x: 0, y: 0 },
    contact: null as Contact | null,
    held: false,
    deadline: null as number | null,
    now: 0,
  },
  steps: {
    down(s, origin: Point) {
      s.contact = { origin, ghost: null }
      s.deadline = s.now + 500
      s.held = false
    },
    advance(s, ms: number) {
      s.now += ms
    },
    timer(s) {
      if (s.deadline === null || s.now < s.deadline) return
      s.deadline = null
      s.held = true
      return { _tag: "menu" }
    },
    move(s, point: Point) {
      if (!s.contact || s.held) return
      const { origin, ghost } = s.contact
      if (ghost || Math.hypot(point.x - origin.x, point.y - origin.y) >= 8) {
        s.contact.ghost = point
        s.deadline = null
      }
    },
    up(s) {
      const current = s.contact
      if (!current) return
      s.contact = s.deadline = null
      const held = s.held
      s.held = false
      if (current.ghost) {
        s.pin = current.ghost
        return
      }
      if (!held) return { _tag: "open" }
      return
    },
    lost(s) {
      s.contact = null
      s.held = false
    },
  },
}).runs(({ down, advance, timer, move, up, lost }) => {
  const point = (x: number) => ({ x, y: 0 })
  const press = down(point(0)),
    drag = move(point(8))
  return {
    Tap: [
      [press, move(point(7)), advance(490), up(), { pin: point(0), $outputs: [{ _tag: "open" }] }],
    ],
    Drag: [[press, advance(490), drag, move(point(2)), up(), { pin: point(2), $outputs: [] }]],
    Boundary: [
      [press, advance(500), timer(), drag, up(), { pin: point(0), $outputs: [{ _tag: "menu" }] }],
    ],
    "Boundary reversed": [
      [press, advance(500), drag, timer(), up(), { pin: point(8), $outputs: [] }],
    ],
    Lost: [
      [
        press,
        advance(100),
        lost(),
        advance(400),
        timer(),
        { contact: null, $outputs: [{ _tag: "menu" }] },
      ],
    ],
  }
})

type Shortcut = "hand" | "picker"
type Tool = "brush" | Shortcut
cases("original/interaction/tools", {
  initial: {
    tool: "brush" as Tool,
    previous: null as Tool | null,
    pressed: [] as Shortcut[],
    stroke: null as Point[] | null,
  },
  steps: {
    start(s, point: Point) {
      if (s.tool === "brush") s.stroke = [point]
    },
    down(s, key: Shortcut) {
      if (s.pressed.includes(key)) return
      s.pressed.push(key)
      s.previous = s.tool
      s.tool = key
    },
    release(s, key: Shortcut) {
      s.pressed = s.pressed.filter((k) => k !== key)
      if (s.previous) s.tool = s.previous
      s.previous = null
    },
    move(s, point: Point) {
      if (s.tool === "brush") {
        s.stroke?.push(point)
        return
      }
      return { _tag: s.tool === "hand" ? "pan" : "sample", point }
    },
    up(s) {
      if (s.tool !== "brush" || !s.stroke) return
      const points = s.stroke
      s.stroke = null
      return { _tag: "commit", points }
    },
    blur(s) {
      s.pressed = []
    },
  },
}).runs(({ start, down, release, move, up, blur }) => {
  const a = { x: 0, y: 0 },
    b = { x: 2, y: 3 },
    c = { x: 6, y: 1 }
  return {
    Resume: [
      [
        start(a),
        down("hand"),
        move(b),
        release("hand"),
        { tool: "brush", stroke: [a], $outputs: [{ _tag: "pan", point: b }] },
      ],
      [move(c), up(), { stroke: null, $outputs: [{ _tag: "commit", points: [a, c] }] }],
    ],
    Nested: [
      [
        down("hand"),
        down("picker"),
        release("picker"),
        release("hand"),
        { tool: "hand", previous: null, pressed: [] },
      ],
    ],
    Focus: [[down("hand"), blur(), { tool: "hand", pressed: [] }]],
  }
})
