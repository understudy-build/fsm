import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Feed = { id: string; seq: number } & (
  | { type: "create" | "remove" }
  | { type: "add"; photo: string }
)
cases("original/distributed/album", {
  initial: {
    albums: {} as Record<string, string[]>,
    cursor: { album: 0, photo: 0 },
  },
  steps: {
    receive(s, event: Feed) {
      const channel = event.type === "add" ? "photo" : "album"
      if (event.seq <= s.cursor[channel]) return
      const { id } = event
      if (event.type === "create") s.albums[id] = []
      else if (event.type === "remove") delete s.albums[id]
      else if (event.type === "add") s.albums[id]?.push(event.photo)
      s.cursor[channel] = event.seq
    },
    reconnect(s) {
      return { _tag: "resume", after: s.cursor }
    },
  },
}).runs(({ receive, reconnect }) => {
  const create = receive({ type: "create", seq: 1, id: "A" })
  const photo = receive({ type: "add", seq: 1, id: "A", photo: "X" })
  const cursor = { album: 1, photo: 1 }
  return {
    Normal: [[create, photo, { albums: { A: ["X"] } }]],
    Reorder: [
      [photo, create, { albums: { A: [] }, cursor }],
      [reconnect(), { albums: { A: [] }, $outputs: [{ _tag: "resume", after: cursor }] }],
    ],
    Reuse: [
      [
        create,
        receive({ type: "remove", seq: 2, id: "A" }),
        receive({ type: "create", seq: 3, id: "A" }),
        photo,
        { albums: { A: ["X"] }, cursor: { album: 3, photo: 1 } },
      ],
    ],
  }
})

type Site = "east" | "west"
type Entry = { team: string; time: number }
type Registration = Entry & { alias: string; site: Site }
function directory() {
  return {} as Record<string, Entry>
}
cases("original/distributed/aliases", {
  initial: {
    east: directory(),
    west: directory(),
    teams: {} as Record<string, string>,
  },
  steps: {
    register(s, { site, team, time, alias }: Registration) {
      if (s[site][alias]) return { _tag: "taken", team }
      s.teams[team] = alias
      s[site][alias] = { team, time }
      return { _tag: "invite", alias }
    },
    deliver(s, { site, team, time, alias }: Registration) {
      const entry = s[site][alias]
      if (!entry || time > entry.time) s[site][alias] = { team, time }
    },
    open(s, { site, alias }: { site: Site; alias: string }) {
      return { _tag: "show", team: s[site][alias]?.team }
    },
  },
}).runs(({ register, deliver, open }) => {
  const alias = "blue"
  const first = { team: "A", time: 10 }
  const last = { team: "B", time: 11 }
  const A = { site: "east", alias, ...first } as const
  const B = { site: "west", alias, ...last } as const
  const invited = { _tag: "invite" as const, alias }
  const tie = { ...B, time: 10 }
  const exchange = [deliver({ ...A, site: "west" }), deliver({ ...tie, site: "east" })] as const
  return {
    Normal: [
      [
        register(A),
        deliver({ ...A, site: "west" }),
        register(B),
        { teams: { A: alias }, $outputs: [invited, { _tag: "taken", team: "B" }] },
      ],
    ],
    Partition: [
      [
        register(A),
        register(B),
        { east: { blue: first }, west: { blue: last }, $outputs: [invited, invited] },
      ],
      [
        deliver({ ...A, site: "west" }),
        deliver({ ...B, site: "east" }),
        open({ site: "east", alias }),
        {
          east: { blue: last },
          west: { blue: last },
          teams: { A: alias, B: alias },
          $outputs: [{ _tag: "show", team: "B" }],
        },
      ],
    ],
    Tie: [
      [
        register(A),
        register(tie),
        ...exchange,
        ...exchange,
        { east: { blue: first }, west: { blue: { team: "B", time: 10 } } },
      ],
    ],
  }
})

type Reader = "A" | "B"
cases("original/distributed/ballots", {
  initial: {
    reports: { A: [] as number[], B: [] as number[] },
    stored: { A: 0, B: 0 },
    entries: 0,
  },
  steps: {
    scan(s, id: Reader) {
      s.entries++
      s.reports[id].push(s.reports[id].length + 1)
    },
    report(s, { id, index }: { id: Reader; index: number }) {
      const count = s.reports[id][index]
      if (count !== undefined) s.stored[id] = Math.max(s.stored[id], count)
    },
    reset(s, id: Reader) {
      s.reports[id] = []
    },
    view(s) {
      return { _tag: "count", total: s.stored.A + s.stored.B }
    },
  },
}).runs(({ scan, report, reset, view }) => {
  const a = scan("A")
  const send = (n: number) => report({ id: "A", index: n - 1 })
  const b = [scan("B"), report({ id: "B", index: 0 })] as const
  const total = (n: number) => ({ $outputs: [{ _tag: "count" as const, total: n }] })
  return {
    Order: [[a, a, send(2), send(2), send(1), ...b, view(), total(3)]],
    Offline: [[a, a, ...b, view(), total(1), send(2), view(), total(3)]],
    Replace: [
      [a, a, a, send(3), reset("A"), a, send(1), a, send(2), view(), { ...total(3), entries: 5 }],
      [a, send(3), a, send(4), view(), { ...total(4), entries: 7 }],
    ],
  }
})

type Node = "A" | "B" | "C"
function controller(role: "leader" | "follower" | "candidate" | "stopped" = "follower") {
  return { role, term: 4, voted: "A" as Node | null, votes: new Set<Node>(), deadline: 3 }
}
type Controller = ReturnType<typeof controller>
function acceptTerm(controller: Controller, term: number) {
  if (controller.role === "stopped" || term < controller.term) return false
  if (term > controller.term) {
    controller.term = term
    controller.role = "follower"
    controller.voted = null
    controller.votes.clear()
  }
  return true
}
// A partition withholds messages between controllers. Commands have an independent delivery path.
cases("original/distributed/election", {
  initial: {
    A: controller("leader"),
    B: controller(),
    C: controller(),
    commands: [] as string[],
    display: "",
  },
  steps: {
    stop(s, id: Node) {
      s[id].role = "stopped"
    },
    timeout(s, { id, now }: { id: Node; now: number }) {
      const node = s[id]
      if (node.role === "stopped" || node.role === "leader" || now < node.deadline) return
      node.term++
      node.role = "candidate"
      node.voted = id
      node.votes = new Set([id])
      node.deadline = now + 3
      return { _tag: "solicit", id, term: node.term }
    },
    vote(s, { candidate, voter, term }: { candidate: Node; voter: Node; term: number }) {
      const node = s[voter]
      if (!acceptTerm(node, term) || (node.voted && node.voted !== candidate)) return
      node.voted = candidate
      const target = s[candidate]
      if (target.term !== term || target.role !== "candidate") return
      target.votes.add(voter)
      if (target.votes.size >= 2) target.role = "leader"
    },
    heartbeat(s, { to, term, at }: { to: Node; term: number; at: number }) {
      if (acceptTerm(s[to], term)) s[to].deadline = at + 3
    },
    publish(s, { id, color }: { id: Node; color: string }) {
      if (s[id].role === "leader") s.commands.push(color)
    },
    deliver(s, index: number) {
      const [color] = s.commands.splice(index, 1)
      if (color) s.display = color
    },
    leaders(s) {
      const nodes = ["A", "B", "C"] as const
      return nodes
        .filter((id) => s[id].role === "leader")
        .map((id) => ({ _tag: "leader", id, term: s[id].term }))
    },
  },
}).runs(({ stop, timeout, vote, heartbeat, publish, deliver, leaders }) => {
  const start = timeout({ id: "B", now: 3 })
  const elect = [start, vote({ candidate: "B", voter: "C", term: 5 })] as const
  const beat = heartbeat({ to: "A", term: 5, at: 4 })
  const blue = publish({ id: "B", color: "blue" })
  const amber = publish({ id: "A", color: "amber" })
  const b = { _tag: "leader" as const, id: "B" as const, term: 5 }
  const request = { _tag: "solicit" as const, id: "B" as const, term: 5 }
  return {
    Failover: [
      [stop("A"), ...elect, blue, leaders(), { commands: ["blue"], $outputs: [request, b] }],
    ],
    Split: [
      [
        ...elect,
        blue,
        deliver(0),
        { display: "blue" },
        amber,
        deliver(0),
        leaders(),
        { display: "amber", $outputs: [{ _tag: "leader", id: "A", term: 4 }, b] },
      ],
      [beat, leaders(), { display: "amber", $outputs: [b] }],
    ],
    Queued: [
      [
        amber,
        ...elect,
        beat,
        blue,
        deliver(1),
        leaders(),
        { display: "blue", $outputs: [request, b] },
        deliver(0),
        { display: "amber" },
      ],
    ],
    "No majority": [
      [
        stop("A"),
        start,
        timeout({ id: "C", now: 3 }),
        blue,
        publish({ id: "C", color: "red" }),
        {
          commands: [],
          B: {
            ...controller("candidate"),
            term: 5,
            voted: "B",
            votes: new Set(["B"]),
            deadline: 6,
          },
          C: {
            ...controller("candidate"),
            term: 5,
            voted: "C",
            votes: new Set(["C"]),
            deadline: 6,
          },
        },
      ],
    ],
  }
})

type Change = { seq: number; id: string; remove?: boolean }
const dashboard = {
  loading: true,
  rows: [] as string[],
  seq: 0,
  buffer: [] as Change[],
  fresh: null as string[] | null,
}
function apply(s: typeof dashboard, event: Change) {
  if (event.seq <= s.seq) return
  if (event.remove) s.rows = s.rows.filter((id) => id !== event.id)
  else if (!s.rows.includes(event.id)) s.rows.push(event.id)
  s.seq = event.seq
}
cases("original/distributed/failover", {
  initial: dashboard,
  steps: {
    receive(s, event: Change) {
      if (s.loading) s.buffer.push(event)
      else apply(s, event)
    },
    snapshot(s, { rows, seq }: { rows: string[]; seq: number }) {
      s.rows = rows
      s.seq = seq
      s.loading = false
      for (const event of s.buffer) apply(s, event)
      s.buffer = []
    },
    resume(s) {
      return { _tag: "resume" as const, after: s.seq }
    },
    fresh(s, changes: Change[]) {
      const next = { ...dashboard, rows: [] as string[] }
      for (const event of changes) apply(next, event)
      s.fresh = next.rows
    },
  },
}).runs(({ receive, snapshot, resume, fresh }) => {
  const a = { seq: 20, id: "A" },
    b = { seq: 21, id: "B" },
    remove = { seq: 22, id: "A", remove: true }
  const install = snapshot({ seq: 20, rows: ["A"] })
  const gap = [receive(remove), receive(b), install] as const
  return {
    Overlap: [[receive(a), receive(b), install, { seq: 21, rows: ["A", "B"] }]],
    Gap: [
      [...gap, { seq: 22, rows: [] }],
      [resume(), { rows: [], $outputs: [{ _tag: "resume", after: 22 }] }],
    ],
    Fresh: [[...gap, fresh([a, b, remove]), { seq: 22, rows: [], fresh: ["B"] }]],
  }
})

type Edit = { position: number } & (
  | { kind: "insert" | "replace"; text: string }
  | { kind: "delete" }
)
type Side = "left" | "right"
function document() {
  return { paragraphs: ["A", "B", "C"], version: 7 }
}
function editor() {
  return { ...document(), pending: [] as Edit[], warning: false }
}
function applyEdit(paragraphs: string[], edit: Edit) {
  const i = edit.position - 1
  if (i < 0 || i > paragraphs.length || (i === paragraphs.length && edit.kind !== "insert"))
    return false
  if (edit.kind === "delete") paragraphs.splice(i, 1)
  else paragraphs.splice(i, edit.kind === "insert" ? 0 : 1, edit.text)
  return true
}
cases("original/distributed/paragraphs", {
  initial: { server: document(), left: editor(), right: editor() },
  steps: {
    edit(s, { side, op }: { side: Side; op: Edit }) {
      if (applyEdit(s[side].paragraphs, op)) s[side].pending.push(op)
    },
    reconnect(s, side: Side) {
      const local = s[side],
        server = s.server
      const attempts = [{ _tag: "submit", side, version: local.version }]
      if (local.version !== server.version) {
        local.version = server.version
        local.paragraphs = [...server.paragraphs]
        for (const op of local.pending) {
          if (!applyEdit(local.paragraphs, op)) {
            local.warning = true
            return attempts
          }
        }
        attempts.push({ _tag: "submit", side, version: local.version })
      }
      for (const op of local.pending) applyEdit(server.paragraphs, op)
      local.version = ++server.version
      local.paragraphs = [...server.paragraphs]
      local.pending = []
      return attempts
    },
    warnings(s) {
      return [s.left, s.right].flatMap((local) =>
        local.warning ? [{ _tag: "warning", pending: local.pending }] : [],
      )
    },
  },
}).runs(({ edit, reconnect, warnings }) => {
  const left = (op: Edit) => edit({ side: "left", op })
  const right = (op: Edit) => edit({ side: "right", op })
  const change = { kind: "replace", position: 3, text: "C2" } as const
  const both = [reconnect("left"), reconnect("right")] as const
  return {
    Separate: [
      [
        left({ kind: "replace", position: 1, text: "A2" }),
        right(change),
        ...both,
        {
          server: { version: 9, paragraphs: ["A2", "B", "C2"] },
          $outputs: [
            { _tag: "submit", side: "left", version: 7 },
            { _tag: "submit", side: "right", version: 7 },
            { _tag: "submit", side: "right", version: 8 },
          ],
        },
      ],
    ],
    Moved: [
      [
        left({ kind: "insert", position: 1, text: "X" }),
        right({ kind: "replace", position: 2, text: "Y" }),
        ...both,
        { server: { version: 9, paragraphs: ["X", "Y", "B", "C"] } },
      ],
    ],
    Same: [
      [
        left({ kind: "replace", position: 2, text: "L" }),
        right({ kind: "replace", position: 2, text: "R" }),
        reconnect("right"),
        reconnect("left"),
        { server: { version: 9, paragraphs: ["A", "L", "C"] } },
        warnings(),
        { $outputs: [] },
      ],
    ],
    Missing: [
      [
        left({ kind: "delete", position: 1 }),
        right(change),
        ...both,
        { server: { version: 8, paragraphs: ["B", "C"] } },
        warnings(),
        { $outputs: [{ _tag: "warning", pending: [change] }] },
      ],
    ],
  }
})

const stock = { quantity: 4, revision: 12 }
cases("original/distributed/replica", {
  initial: {
    primary: stock,
    A: stock,
    B: stock,
    visible: stock,
    replies: {} as Partial<Record<Reader, typeof stock>>,
  },
  steps: {
    save(s, delta: number) {
      s.primary = { quantity: s.visible.quantity + delta, revision: s.primary.revision + 1 }
    },
    ack(s) {
      s.visible = s.primary
      return { _tag: "reload" }
    },
    replicate(s, id: Reader) {
      s[id] = s.primary
    },
    read(s, id: Reader) {
      s.replies[id] = s[id]
    },
    finish(s, id: Reader) {
      const reply = s.replies[id]
      if (reply) s.visible = reply
      delete s.replies[id]
    },
  },
}).runs(({ save, ack, replicate, read, finish }) => {
  const updated = { quantity: 7, revision: 13 }
  return {
    "Caught up": [[save(3), ack(), replicate("A"), read("A"), finish("A"), { visible: updated }]],
    Lag: [
      [
        save(3),
        ack(),
        { visible: updated },
        read("B"),
        finish("B"),
        { visible: stock, primary: updated },
      ],
      [save(1), { primary: { quantity: 5, revision: 14 } }],
    ],
    Reverse: [
      [
        save(3),
        ack(),
        read("B"),
        replicate("A"),
        read("A"),
        finish("A"),
        { visible: updated },
        finish("B"),
        { visible: stock },
      ],
    ],
  }
})

type Note = { version: number; text: string }
type Marker = { version: number; deleted: number }
const original = { version: 4, text: "N" }
cases("original/distributed/tombstone", {
  initial: {
    server: original as Note | Marker | null,
    A: original as Note | null,
    B: original as Note | null,
    dirty: false,
    day: 0,
  },
  steps: {
    drop(s) {
      if (s.server) {
        s.server = { version: s.server.version + 1, deleted: s.day }
        s.A = null
      }
    },
    edit(s, text: string) {
      if (s.B) {
        s.B = { ...s.B, text }
        s.dirty = true
      }
    },
    advance(s, day: number) {
      s.day = day
    },
    clean(s) {
      if (s.server && "deleted" in s.server && s.day - s.server.deleted >= 7) s.server = null
    },
    reconnect(s) {
      if (s.dirty && s.B) {
        if (s.server && "deleted" in s.server) {
          s.B = null
          s.dirty = false
          return { _tag: "deleted" }
        }
        if (s.server && s.server.version !== s.B.version) return { _tag: "conflict" }
        s.server = { version: (s.server?.version ?? 0) + 1, text: s.B.text }
        s.dirty = false
        s.B = s.server
        return { _tag: "saved" }
      }
      s.B = s.server && "text" in s.server ? s.server : null
      return
    },
    refresh(s) {
      s.A = s.server && "text" in s.server ? s.server : null
    },
  },
}).runs(({ drop, edit, advance, clean, reconnect, refresh }) => {
  const recreated = { version: 1, text: "edited" }
  const deleted = { B: null, dirty: false, $outputs: [{ _tag: "deleted" as const }] }
  return {
    Early: [[drop(), edit("edited"), advance(6), reconnect(), deleted]],
    Late: [
      [
        drop(),
        edit("edited"),
        advance(8),
        clean(),
        reconnect(),
        { B: recreated, server: recreated, A: null },
        refresh(),
        { A: recreated },
      ],
    ],
    "Read only": [
      [drop(), advance(8), clean(), reconnect(), { server: null, B: null, $outputs: [] }],
    ],
    Boundary: [[drop(), edit("edited"), advance(7), reconnect(), deleted]],
  }
})
