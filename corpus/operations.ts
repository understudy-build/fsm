import { suite } from "./suite.js"

export const { cases, examples } = suite()

const recorder = {
  initialization: "idle",
  stored: "",
  owner: "",
  listeners: "none",
  heartbeat: Infinity,
  tracking: true,
  visible: true,
  focused: true,
  ending: "idle",
  deleting: false,
  deadline: Infinity,
}
function terminate(s: typeof recorder, now: number) {
  if (s.initialization === "pending") {
    s.ending = "waiting"
    return
  }
  s.heartbeat = Infinity
  s.listeners = "termination"
  s.stored = ""
  s.ending = "cleanup"
  s.deleting = true
  s.deadline = now + 1000
  return { _tag: "deleteEvents" }
}
cases("operations/activity-log", {
  initial: recorder,
  steps: {
    load(s, { stored, owner }: { stored: string; owner: string }) {
      if (s.initialization !== "idle") return
      s.owner = owner
      s.stored = stored
      if (stored === owner) {
        s.initialization = "ready"
        return
      }
      s.initialization = "pending"
      return { _tag: "deleteDatabase" }
    },
    deleted(s, { ok, at }: { ok: boolean; at: number }) {
      if (s.initialization !== "pending") return
      s.initialization = ok ? "ready" : "failed"
      if (ok) s.stored = s.owner
      if (s.ending === "waiting") return terminate(s, at)
      return
    },
    register(s, at: number) {
      if (s.initialization === "ready") {
        s.listeners = "active"
        if (!Number.isFinite(s.heartbeat)) s.heartbeat = at + 300000
      }
    },
    hide(s) {
      s.visible = false
    },
    advance(s, now: number) {
      const outputs = []
      while (s.heartbeat <= now) {
        if (s.focused && s.visible && s.tracking)
          outputs.push({ _tag: "activity", at: s.heartbeat })
        s.heartbeat += 300000
      }
      if (now >= s.deadline) s.ending = "returned"
      return outputs
    },
    end: terminate,
    deletedEvents(s) {
      s.ending = "returned"
      s.deadline = Infinity
      s.deleting = false
    },
  },
}).runs(({ load, deleted, register, hide, advance, end, deletedEvents }) => {
  const same = load({ stored: "A", owner: "A" }),
    different = load({ stored: "B", owner: "A" })
  return {
    Same: [
      [same, register(0), advance(300000), { $outputs: [{ _tag: "activity", at: 300000 }] }],
      [hide(), advance(600000), { $outputs: [] }],
    ],
    Blocked: [
      [
        different,
        deleted({ ok: false, at: 0 }),
        register(1),
        register(2),
        {
          initialization: "failed",
          listeners: "none",
          heartbeat: Infinity,
          $outputs: [{ _tag: "deleteDatabase" }],
        },
      ],
    ],
    Slow: [
      [
        same,
        register(0),
        end(0),
        { heartbeat: Infinity, stored: "", deleting: true, ending: "cleanup" },
      ],
      [advance(1000), { ending: "returned", deleting: true }, deletedEvents(), { deleting: false }],
    ],
    Startup: [
      [
        different,
        end(0),
        advance(1000),
        { ending: "waiting", deleting: false, initialization: "pending" },
      ],
    ],
  }
})

cases("operations/column-mapping", {
  initial: {
    address: "",
    columns: [] as string[],
    languages: [] as string[],
    route: "import",
    session: "",
    notice: "",
    submitting: false,
  },
  steps: {
    route(s, address: string) {
      if (!address) {
        s.notice = "missing"
        return
      }
      s.address = address
      if (!s.columns.length) return { _tag: "analyze", address }
      return
    },
    languages(s, values: string[]) {
      s.languages = values
    },
    analysis(s, result: string[] | "missing" | "failure" | "timeout" | "download") {
      if (result === "missing") return
      if (result === "timeout" || result === "download") {
        s.notice = result
        return
      }
      if (result === "failure" || !result.length) {
        s.notice = "analysis"
        s.route = "list"
        return
      }
      s.columns = result
    },
    render(s) {
      return {
        _tag:
          !s.address || !s.columns.length || !s.languages.length || s.submitting
            ? "loader"
            : "mapper",
      }
    },
    submit(s, mappings: Record<string, string>) {
      if (!s.columns.length || s.columns.some((c) => !mappings[c])) return
      s.submitting = true
      return { _tag: "import", address: s.address, mappings }
    },
    created(s, result: { session: string } | "unknown" | "rejected") {
      s.submitting = false
      if (result === "rejected") s.notice = "import"
      else if (result !== "unknown") {
        s.route = "list"
        s.session = result.session
      }
    },
  },
}).runs(({ route, languages, analysis, render, submit, created }) => {
  const a = route("A"),
    columns = analysis(["name"]),
    locales = languages(["en", "fr"]),
    mappings = { name: "title" },
    send = submit(mappings)
  const loader = { _tag: "loader" as const },
    mapper = { _tag: "mapper" as const }
  return {
    Languages: [
      [
        a,
        columns,
        { columns: ["name"] },
        render(),
        locales,
        render(),
        { $outputs: [loader, mapper] },
      ],
      [send, created({ session: "one" }), { route: "list", session: "one" }],
    ],
    Timeout: [
      [
        a,
        locales,
        analysis("timeout"),
        { notice: "timeout", route: "import" },
        render(),
        { $outputs: [loader] },
      ],
    ],
    Refused: [[a, analysis("failure"), { route: "list", notice: "analysis" }]],
    Route: [
      [
        a,
        columns,
        locales,
        route("B"),
        { address: "B", columns: ["name"], $outputs: [{ _tag: "analyze", address: "A" }] },
      ],
      [send, { $outputs: [{ _tag: "import", address: "B", mappings }] }],
    ],
    Unexpected: [
      [
        a,
        columns,
        locales,
        send,
        created("unknown"),
        { route: "import", notice: "", submitting: false },
        render(),
        { $outputs: [mapper] },
      ],
    ],
  }
})

type Document = { name: string; size: number }
const documents = {
  open: true,
  library: [] as string[],
  snapshot: [] as string[],
  selection: [] as Document[],
  queue: [] as Document[],
  stage: "idle",
  errors: [] as string[],
}
function upload(s: typeof documents) {
  while (s.queue.length) {
    const file = s.queue[0]!
    if (file.size > 50 * 1024 * 1024) s.errors.push("size " + file.name)
    else if (s.snapshot.includes(file.name)) s.errors.push("duplicate " + file.name)
    else {
      s.stage = "bytes"
      return [{ _tag: "upload", name: file.name }]
    }
    s.queue.shift()
  }
  s.open = false
  s.selection = []
  s.stage = "idle"
  return []
}
cases("operations/documents", {
  initial: documents,
  steps: {
    existing(s, names: string[]) {
      s.library = names
    },
    drop(s, files: Document[]) {
      const valid = files.filter((f) => !f.name.endsWith(".exe"))
      if (valid.length !== files.length) s.errors.push("type")
      if (valid.length) s.selection = valid
      if (!s.selection.length || s.stage !== "idle") return
      if (s.selection.length + s.library.length > 15) {
        s.errors.push("limit")
        return
      }
      s.snapshot = [...s.library]
      s.queue = [...s.selection]
      return [{ _tag: "announce", count: s.queue.length }, ...upload(s)]
    },
    settle(s, ok: boolean) {
      const file = s.queue[0]
      if (!file) return
      if (ok && s.stage === "bytes") {
        s.stage = "processing"
        return { _tag: "process", name: file.name }
      }
      if (!ok) s.errors.push("failed " + file.name)
      else s.library.push(file.name)
      s.queue.shift()
      return upload(s)
    },
    close(s) {
      s.open = false
      s.selection = []
    },
  },
}).runs(({ existing, drop, settle }) => {
  const a = { name: "A", size: 1 },
    b = { name: "B", size: 1 },
    c = { name: "C", size: 1 },
    large = { ...a, size: 51 * 1024 * 1024 }
  const announce = { _tag: "announce" as const, count: 2 },
    accept = settle(true)
  const start = (name: string) => ({ _tag: "upload" as const, name }),
    process = (name: string) => ({ _tag: "process" as const, name })
  return {
    Mixed: [
      [
        drop([{ name: "bad.exe", size: 1 }, large, b]),
        { errors: ["type", "size A"], $outputs: [announce, start("B")] },
      ],
      [
        accept,
        settle(false),
        {
          open: false,
          library: [],
          errors: ["type", "size A", "failed B"],
          $outputs: [process("B")],
        },
      ],
    ],
    Quota: [
      [
        existing(Array.from({ length: 14 }, (_, i) => String(i))),
        drop([large, b]),
        { errors: ["limit"], open: true, selection: [large, b], $outputs: [] },
      ],
    ],
    Replace: [
      [
        drop([a, b]),
        drop([c]),
        { selection: [c], queue: [a, b], $outputs: [announce, start("A")] },
      ],
      [
        accept,
        accept,
        accept,
        accept,
        {
          open: false,
          selection: [],
          library: ["A", "B"],
          $outputs: [process("A"), start("B"), process("B")],
        },
      ],
    ],
    Names: [
      [
        drop([a, a]),
        accept,
        accept,
        { library: ["A"], $outputs: [announce, start("A"), process("A"), start("A")] },
      ],
    ],
  }
})

type Grid = "A" | "B"
type Layout = { charts: string[] }
type Drafts = Partial<Record<Grid, Layout>>
const grids = {
  saved: { A: { charts: ["chart"] }, B: { charts: [] } } as Record<Grid, Layout>,
  drafts: {} as Drafts,
  chart: "",
  source: null as Grid | null,
  preview: null as Grid | null,
  id: 0,
  moves: [] as { from: Grid; to: Grid; removed: Layout; added: Layout }[],
}
function layout(s: typeof grids, id: Grid) {
  return s.drafts[id] ?? s.saved[id]
}
cases("operations/grid-move", {
  initial: grids,
  steps: {
    drag(s, { from, chart }: { from: Grid; chart: string }) {
      s.source = from
      s.chart = chart
    },
    hover(s, id: Grid) {
      s.preview = id
    },
    leave(s, descendant: boolean) {
      if (!descendant) s.preview = null
    },
    drop(s, id: Grid) {
      const from = s.source
      if (!from || from === id) return
      const removed = { charts: layout(s, from).charts.filter((chart) => chart !== s.chart) }
      const added = { charts: [...layout(s, id).charts, "local-" + ++s.id] }
      s.drafts[from] = removed
      s.drafts[id] = added
      s.moves.push({ from, to: id, removed, added })
      s.source = s.preview = null
      s.chart = ""
      return { _tag: "move", removed, added }
    },
    save(s, { id, charts }: { id: Grid; charts: string[] }) {
      if (s.drafts[id]) {
        s.drafts[id] = { charts }
        return
      }
      s.saved[id] = { charts }
      return { _tag: "save", id, charts }
    },
    finish(s, ok: boolean) {
      const pair = s.moves.shift()
      if (!pair || ok) return
      const { from, to, removed, added } = pair
      if (s.drafts[from] === removed && s.drafts[to] === added) {
        delete s.drafts[from]
        delete s.drafts[to]
      }
    },
    reload(s) {
      s.source = s.preview = null
      s.chart = ""
      s.drafts = {}
    },
    visible(s, id: Grid) {
      return { _tag: "visible", id, charts: layout(s, id).charts }
    },
  },
}).runs(({ drag, hover, leave, drop, save, finish, reload, visible }) => {
  const dragA = drag({ from: "A", chart: "chart" }),
    move = drop("B")
  const drafts = { A: { charts: [] }, B: { charts: ["local-1"] } },
    replaced = { ...drafts, B: { charts: ["local-1", "other"] } }
  return {
    Hover: [[dragA, hover("B"), leave(true), { preview: "B" }]],
    Rollback: [
      [
        dragA,
        move,
        { drafts },
        finish(false),
        visible("A"),
        { drafts: {}, $outputs: [{ _tag: "visible", id: "A", charts: ["chart"] }] },
      ],
    ],
    Overlap: [
      [
        dragA,
        move,
        save({ id: "B", charts: replaced.B.charts }),
        { drafts: replaced, $outputs: [{ _tag: "move", removed: drafts.A, added: drafts.B }] },
      ],
      [finish(false), { drafts: replaced }],
    ],
    Reload: [
      [
        dragA,
        move,
        reload(),
        { drafts: {} },
        dragA,
        move,
        // A later pair has the same source layout but independent ownership.
        finish(false),
        {
          drafts: { A: drafts.A, B: { charts: ["local-2"] } },
          $outputs: [{ _tag: "move", removed: drafts.A, added: { charts: ["local-2"] } }],
        },
      ],
    ],
  }
})

const invites = {
  queue: ["A", "B", "C"],
  admins: ["B"],
  sending: false,
  retry: false,
  due: Infinity,
  denied: false,
  success: [] as string[],
  errors: {} as Record<string, string>,
}
function invite(s: typeof invites, at: number) {
  s.due = Infinity
  return { _tag: "send", id: s.queue[0]!, at }
}
cases("operations/invitations", {
  initial: invites,
  steps: {
    submit(s, at: number) {
      s.sending = true
      return invite(s, at)
    },
    advance(s, now: number) {
      if (now >= s.due) return invite(s, s.due)
      return
    },
    respond(
      s,
      { at, result }: { at: number; result: "accepted" | "invalid" | "forbidden" | "limited" },
    ) {
      if (!s.sending || Number.isFinite(s.due)) return
      if (result === "limited" && !s.retry) {
        s.retry = true
        s.due = at + 1100
        return
      }
      const id = s.queue.shift()!
      if (result === "accepted") s.success.push(id)
      else if (result === "forbidden" && s.admins.includes(id)) {
        s.denied = true
        s.sending = false
        return
      } else if (result === "limited") {
        for (const row of [id, ...s.queue.splice(0)]) s.errors[row] = "limited"
      } else s.errors[id] = result === "forbidden" ? "role" : result
      s.retry = false
      if (s.queue.length) s.due = at + 1100
      else s.sending = false
    },
  },
}).runs(({ submit, advance, respond }) => {
  const send = (id: string, at: number) => ({ _tag: "send", id, at }),
    a = submit(0),
    limit = respond({ at: 0, result: "limited" })
  return {
    Spacing: [
      [
        a,
        respond({ at: 2000, result: "accepted" }),
        { due: 3100, sending: true, $outputs: [send("A", 0)] },
      ],
      [
        advance(3100),
        respond({ at: 3100, result: "invalid" }),
        advance(4200),
        { errors: { B: "invalid" }, $outputs: [send("B", 3100), send("C", 4200)] },
      ],
    ],
    Retry: [
      [
        a,
        limit,
        advance(1100),
        respond({ at: 1100, result: "accepted" }),
        { success: ["A"], $outputs: [send("A", 0), send("A", 1100)] },
      ],
    ],
    Cap: [
      [
        a,
        limit,
        advance(1100),
        respond({ at: 1100, result: "limited" }),
        {
          sending: false,
          errors: { A: "limited", B: "limited", C: "limited" },
          $outputs: [send("A", 0), send("A", 1100)],
        },
      ],
    ],
    Role: [
      [
        a,
        respond({ at: 0, result: "forbidden" }),
        advance(1100),
        respond({ at: 1100, result: "forbidden" }),
        {
          denied: true,
          sending: false,
          errors: { A: "role" },
          $outputs: [send("A", 0), send("B", 1100)],
        },
      ],
    ],
  }
})

type Maintenance = { id: string; status: "scheduled" | "started" | "complete"; minutes: number }
cases("operations/maintenance", {
  initial: { banner: null as Maintenance | null, dismissed: [] as string[] },
  steps: {
    check(s, events: Maintenance[]) {
      s.banner = null
      const event = events.find(
        (e) =>
          e.status !== "complete" &&
          (e.status === "started" || Math.floor(e.minutes) <= 7 * 24 * 60),
      )
      if (!event) return
      s.dismissed = s.dismissed.filter((id) => id === event.id && event.status !== "started")
      if (!s.dismissed.length) s.banner = event
    },
    close(s) {
      if (s.banner) {
        s.dismissed.push(s.banner.id)
        s.banner = null
      }
    },
  },
}).runs(({ check, close }) => {
  const a: Maintenance = { id: "A", status: "scheduled", minutes: 7 * 24 * 60 },
    b = { ...a, id: "B" },
    started: Maintenance = { ...a, status: "started", minutes: 0 }
  const pair = check([a, b])
  return {
    "Lead time": [
      [check([{ ...a, minutes: a.minutes + 5 }]), { banner: null }],
      [check([a]), { banner: a }],
    ],
    First: [
      [pair, close(), pair, { banner: null, dismissed: ["A"] }],
      [check([b, a]), close(), pair, { banner: a, dismissed: [] }],
    ],
    Started: [
      [check([a]), close(), check([started]), { banner: started, dismissed: [] }],
      [close(), check([started]), { banner: started }],
    ],
    Gap: [[check([a]), close(), check([]), check([a]), { banner: null, dismissed: ["A"] }]],
  }
})

const presence = {
  active: true,
  mounted: true,
  deadline: 600,
  next: 15,
  queued: Infinity,
  pending: [] as boolean[],
}
function setPresence(s: typeof presence, active: boolean) {
  if (s.active === active) return []
  s.active = active
  s.pending.push(active)
  return [{ _tag: "write", active }]
}
function reset(s: typeof presence, at: number) {
  s.queued = Infinity
  s.next = at + 15
  s.deadline = at + 600
  return setPresence(s, true)
}
function tick(s: typeof presence, now: number) {
  const outputs = []
  if (now >= s.queued) outputs.push(...reset(s, s.queued))
  if (now >= s.deadline) {
    s.deadline = Infinity
    outputs.push(...setPresence(s, false))
  }
  return outputs
}
cases("operations/presence", {
  initial: presence,
  steps: {
    input(s, at: number) {
      if (!s.mounted) return
      const outputs = tick(s, at)
      if (at < s.next) s.queued = s.next
      else outputs.push(...reset(s, at))
      return outputs
    },
    advance: tick,
    reject(s, value: boolean) {
      const i = s.pending.indexOf(value)
      if (i !== -1) s.pending.splice(i, 1)
    },
    unmount(s) {
      s.mounted = false
      s.deadline = s.queued = Infinity
    },
  },
}).runs(({ input, advance, reject, unmount }) => {
  const off = { _tag: "write", active: false },
    on = { _tag: "write", active: true }
  return {
    Quiet: [
      [advance(600), { $outputs: [off] }],
      [input(601), { deadline: 1201, $outputs: [on] }],
    ],
    Renew: [
      [input(540), advance(600), { deadline: 1140, $outputs: [] }],
      [advance(1140), { $outputs: [off] }],
    ],
    Overlap: [[advance(600), input(601), { pending: [false, true], $outputs: [off, on] }]],
    Failure: [
      [
        advance(600),
        input(601),
        reject(true),
        input(621),
        { active: true, deadline: 1221, $outputs: [off, on] },
      ],
    ],
    Unmount: [[advance(540), unmount(), advance(660), { $outputs: [] }]],
  }
})

type Records = Record<string, "pending" | "success" | "failed">
const processing = { tracked: [] as string[], records: {} as Records, pollAt: Infinity }
function reconcile(s: typeof processing, at: number) {
  const outputs = []
  for (const id of s.tracked) {
    const status = s.records[id]
    if (!status || status === "pending") continue
    outputs.push({ _tag: status, id }, { _tag: "invalidate", id })
    s.tracked = s.tracked.filter((x) => x !== id)
  }
  if (!s.tracked.length) s.pollAt = Infinity
  else if (!Number.isFinite(s.pollAt)) s.pollAt = at + 5
  return outputs
}
cases("operations/processing", {
  initial: processing,
  steps: {
    submitted(s, id: string | null) {
      if (id) s.tracked.push(id)
      return [{ _tag: "refresh" }, ...reconcile(s, 0)]
    },
    advance(s, now: number) {
      const outputs = []
      while (s.pollAt <= now) {
        outputs.push({ _tag: "poll", at: s.pollAt })
        s.pollAt += 5
      }
      return outputs
    },
    records(s, { at, list }: { at: number; list: Records }) {
      s.records = list
      return reconcile(s, at)
    },
    remount(s) {
      s.tracked = []
      s.records = {}
      s.pollAt = Infinity
    },
    deleted(_s, ok: boolean) {
      return Array.from({ length: ok ? 2 : 1 }, () => ({ _tag: "invalidate" }))
    },
  },
}).runs(({ submitted, advance, records, remount }) => {
  const a = submitted("A"),
    poll = (at: number) => ({ _tag: "poll" as const, at }),
    refresh = { _tag: "refresh" as const }
  return {
    Split: [
      [
        a,
        submitted("B"),
        records({ at: 0, list: { A: "pending", B: "pending" } }),
        { tracked: ["A", "B"], pollAt: 5 },
      ],
      [
        advance(5),
        records({ at: 5, list: { A: "success", B: "pending" } }),
        {
          tracked: ["B"],
          pollAt: 10,
          $outputs: [poll(5), { _tag: "success", id: "A" }, { _tag: "invalidate", id: "A" }],
        },
      ],
      [
        advance(10),
        records({ at: 10, list: { B: "failed" } }),
        {
          tracked: [],
          pollAt: Infinity,
          $outputs: [poll(10), { _tag: "failed", id: "B" }, { _tag: "invalidate", id: "B" }],
        },
      ],
    ],
    Missing: [
      [
        a,
        ...[5, 10, 15, 20, 25, 30].flatMap((at) => [advance(at), records({ at, list: {} })]),
        { tracked: ["A"], pollAt: 35, $outputs: [refresh, ...[5, 10, 15, 20, 25, 30].map(poll)] },
      ],
    ],
    Remount: [
      [a, remount(), records({ at: 0, list: { A: "pending" } }), { tracked: [], pollAt: Infinity }],
    ],
    "No ID": [[submitted(null), { tracked: [], pollAt: Infinity, $outputs: [refresh] }]],
  }
})

const request = { period: "month", products: ["A", "B"], search: "one", sort: "name", limit: 25 }
cases("operations/report-archive", {
  initial: {
    query: request,
    chart: "ready",
    series: ["A"],
    chartBuilt: false,
    notice: "",
    archive: null as { chart: string[]; details: number[] } | null,
  },
  steps: {
    chart(s, { status, series }: { status: "ready" | "failed" | "empty"; series: string[] }) {
      s.chart = status
      s.series = series
    },
    download(s) {
      if (s.chart === "failed") {
        s.notice = "failure"
        return
      }
      if (!s.series.length) {
        s.notice = "selection"
        return
      }
      if (s.chart === "empty") {
        s.notice = "no usage"
        return
      }
      s.chartBuilt = true
      const { period, products } = s.query
      return { _tag: "details", period, products, sort: "newest", limit: 10000 }
    },
    details(s, response: { rows: number[]; total: number } | "failure") {
      if (!s.chartBuilt) return
      if (response === "failure") {
        s.notice = "failure"
        return { _tag: "propagate", error: "failure" }
      }
      if (!response.rows.length) s.notice = "no usage"
      else if (response.total > response.rows.length) s.notice = "truncated"
      s.archive = { chart: s.series, details: response.rows }
      return { _tag: "save", files: response.rows.length ? ["chart", "details"] : ["chart"] }
    },
  },
}).runs(({ chart, download, details }) => {
  const query = {
    _tag: "details" as const,
    period: "month",
    products: ["A", "B"],
    sort: "newest",
    limit: 10000,
  }
  const save = { _tag: "save" as const, files: ["chart", "details"] },
    rows = Array.from({ length: 10000 }, (_, i) => i)
  return {
    Scope: [
      [download(), { $outputs: [query] }],
      [
        details({ rows: [3, 2, 1], total: 3 }),
        { archive: { chart: ["A"], details: [3, 2, 1] }, $outputs: [save] },
      ],
    ],
    Truncated: [
      [
        download(),
        details({ rows, total: 12500 }),
        { archive: { chart: ["A"], details: rows }, notice: "truncated", $outputs: [query, save] },
      ],
    ],
    Empty: [
      [
        download(),
        details({ rows: [], total: 0 }),
        {
          notice: "no usage",
          archive: { chart: ["A"], details: [] },
          $outputs: [query, { _tag: "save", files: ["chart"] }],
        },
      ],
    ],
    Failure: [
      [
        download(),
        details("failure"),
        {
          chartBuilt: true,
          notice: "failure",
          archive: null,
          $outputs: [query, { _tag: "propagate", error: "failure" }],
        },
      ],
    ],
    Chart: [
      [chart({ status: "failed", series: [] }), download(), { notice: "failure", $outputs: [] }],
    ],
  }
})

type Scope =
  | { ids: string[] }
  | { view: string; edited?: { filter: string; sharing: string; id: string } }
cases("operations/scheduled-job", {
  initial: {
    slot: "",
    notice: "",
    cancelId: "",
    pending: {} as Record<string, boolean>,
    startAt: 0,
    now: 0,
  },
  steps: {
    submit(s, { id, scope, at }: { id: string; scope: Scope; at: number }) {
      s.slot = id
      s.notice = "progress"
      s.cancelId = ""
      s.now = at
      s.pending[id] = "view" in scope
      if ("ids" in scope) return { _tag: "create", ids: scope.ids }
      s.startAt = at + 15
      const target = scope.edited ? { filter: scope.edited.filter } : { view: scope.view }
      return { _tag: "create", ...target, start: s.startAt }
    },
    created(s, { id, at, job }: { id: string; at: number; job: string | null }) {
      s.now = at
      s.notice = job ? "success" : "failure"
      s.cancelId = job && s.pending[id] ? job : ""
      delete s.pending[id]
      return { _tag: s.notice, notice: s.slot }
    },
    cancel(s) {
      if (s.cancelId) return { _tag: "cancel", job: s.cancelId }
      return
    },
    cancelled(s, ok: boolean) {
      s.notice = ok ? "cancelled" : "failed"
      return { _tag: s.notice, notice: s.slot }
    },
  },
}).runs(({ submit, created, cancel, cancelled }) => {
  const view = { view: "X" },
    a = submit({ id: "A", scope: view, at: 0 }),
    ok = created({ id: "A", at: 12, job: "jobA" }),
    progress = { _tag: "success", notice: "A" }
  return {
    Selection: [
      [
        submit({ id: "A", at: 0, scope: { ids: ["X", "Y"] } }),
        ok,
        { cancelId: "", $outputs: [{ _tag: "create", ids: ["X", "Y"] }, progress] },
      ],
    ],
    Snapshot: [
      [
        submit({
          id: "A",
          at: 0,
          scope: { ...view, edited: { filter: "new", sharing: "public", id: "X" } },
        }),
        { $outputs: [{ _tag: "create", filter: "new", start: 15 }] },
      ],
      [ok, { now: 12, startAt: 15, cancelId: "jobA" }],
    ],
    Rejected: [[a, created({ id: "A", at: 1, job: null }), { notice: "failure", cancelId: "" }]],
    Overlap: [
      [
        a,
        ok,
        { cancelId: "jobA" },
        cancel(),
        submit({ id: "B", scope: view, at: 13 }),
        {
          slot: "B",
          pending: { B: true },
          $outputs: [
            { _tag: "cancel", job: "jobA" },
            { _tag: "create", view: "X", start: 28 },
          ],
        },
      ],
      [cancelled(true), { pending: { B: true }, $outputs: [{ _tag: "cancelled", notice: "B" }] }],
    ],
  }
})

type Summaries = Record<string, "idle" | "running">
const catalog = {
  search: "",
  filter: "",
  sort: "name",
  cursor: 1,
  cursorKey: ["", "", "name"],
  selection: {} as Summaries,
  selectionKey: ["", ""],
  page: {} as Summaries,
}
function selected(s: typeof catalog) {
  const [search, filter] = s.selectionKey
  const selection = search === s.search && filter === s.filter ? { ...s.selection } : {}
  for (const [id, status] of Object.entries(s.page)) if (id in selection) selection[id] = status
  return selection
}
cases("operations/selection", {
  initial: catalog,
  steps: {
    load(s, rows: Summaries) {
      s.page = rows
    },
    next(s, rows: Summaries) {
      s.cursor++
      s.page = rows
      s.cursorKey = [s.search, s.filter, s.sort]
    },
    query(s, params: Partial<Pick<typeof catalog, "sort" | "search" | "filter">>) {
      Object.assign(s, params)
      s.page = {}
      const [search, filter, sort] = s.cursorKey
      if (s.search !== search || s.filter !== filter || s.sort !== sort) s.cursor = 1
    },
    select(s, ids: string[]) {
      const map = selected(s)
      for (const [id, status] of Object.entries(s.page)) {
        if (ids.includes(id)) map[id] = status
        else delete map[id]
      }
      s.selection = map
      s.selectionKey = [s.search, s.filter]
    },
    render(s) {
      const map = selected(s),
        ids = Object.keys(map),
        running = ids.filter((id) => map[id] === "running")
      const poll = Object.values(s.page).includes("running")
      return {
        _tag: "actions",
        count: ids.length,
        run: running.length || ids.length > 50 ? [] : ids,
        stop: running,
        poll,
      }
    },
    success(s, action: "stop" | "run" | "copy" | "delete") {
      if (action !== "run") s.selection = {}
    },
  },
}).runs(({ load, next, query, select, render, success }) => {
  const page = load({ A: "idle" }),
    a = select(["A"]),
    run = { _tag: "actions" as const, count: 1, run: ["A"], stop: [], poll: false },
    empty = { ...run, count: 0, run: [] }
  return {
    Pages: [
      [
        page,
        a,
        next({ B: "running" }),
        select(["B"]),
        render(),
        { $outputs: [{ ...empty, count: 2, stop: ["B"], poll: true }] },
      ],
      [success("stop"), { selection: {} }],
    ],
    Sort: [
      [next({ A: "idle" }), a, query({ sort: "date" }), render(), { cursor: 1, $outputs: [run] }],
    ],
    Filter: [
      [
        page,
        a,
        query({ search: "other" }),
        render(),
        query({ search: "" }),
        render(),
        { $outputs: [empty, run] },
      ],
    ],
    Refresh: [
      [load({ A: "running" }), a, page, render(), { $outputs: [run] }],
      [next({ B: "idle" }), render(), { $outputs: [{ ...empty, count: 1, stop: ["A"] }] }],
    ],
  }
})

type Notice = "sign-out" | "user-change"
cases("operations/session-change", {
  initial: {
    mounted: true,
    dialog: "",
    timers: [] as { kind: Notice; due: number }[],
    cleanup: [] as Notice[],
    page: "current",
  },
  steps: {
    receive(s, { kind, at }: { kind: Notice; at: number }) {
      if (!s.mounted) return
      s.dialog = kind
      s.timers.push({ kind, due: at + 5 })
    },
    advance(s, now: number) {
      const due = s.timers.filter((t) => t.due <= now)
      s.timers = s.timers.filter((t) => t.due > now)
      s.cleanup.push(...due.map((x) => x.kind))
      return due.map(() => ({ _tag: "clearCache" }))
    },
    cleaned(s) {
      const kind = s.cleanup.shift()
      if (kind) s.page = kind === "sign-out" ? "sign-out" : "reload"
    },
    unmount(s) {
      s.mounted = false
      s.timers.pop()
    },
  },
}).runs(({ receive, advance, cleaned, unmount }) => {
  const signOut = receive({ kind: "sign-out", at: 0 }),
    change = receive({ kind: "user-change", at: 2 }),
    first = { kind: "sign-out", due: 5 } as const
  return {
    Change: [
      [
        receive({ kind: "user-change", at: 0 }),
        advance(5),
        { dialog: "user-change", page: "current", $outputs: [{ _tag: "clearCache" }] },
      ],
      [cleaned(), { page: "reload" }],
    ],
    Overlap: [
      [
        signOut,
        change,
        { dialog: "user-change", timers: [first, { kind: "user-change", due: 7 }] },
      ],
      [advance(5), cleaned(), { page: "sign-out" }],
    ],
    Unmount: [
      [signOut, change, advance(3), unmount(), { timers: [first] }],
      [advance(5), cleaned(), { page: "sign-out" }],
    ],
  }
})

type Element = { key: string; id: string }
const links = {
  mounted: true,
  document: [] as Element[],
  observed: new Map<string, { id: string; visible: boolean }>(),
  pending: false,
  collected: [] as string[],
  due: Infinity,
  published: [] as string[],
}
function frame(s: typeof links) {
  if (!s.mounted || s.pending) return
  s.pending = true
  return { _tag: "frame" }
}
cases("operations/visible-links", {
  initial: links,
  steps: {
    mutate(s, items: Element[]) {
      s.document = items
      for (const key of s.observed.keys())
        if (!items.some((x) => x.key === key)) s.observed.delete(key)
      for (const { key, id } of items)
        if (id && !s.observed.has(key)) s.observed.set(key, { id, visible: false })
      return frame(s)
    },
    rename(s, { key, id }: Element) {
      const element = s.document.find((item) => item.key === key)
      if (element) element.id = id
    },
    report(s, { key, visible }: { key: string; visible: boolean }) {
      const item = s.observed.get(key)
      if (!item || item.visible === visible) return
      item.visible = visible
      return frame(s)
    },
    frame(s, at: number) {
      if (!s.pending) return
      s.pending = false
      s.collected = s.document.flatMap(({ key }) => {
        const item = s.observed.get(key)
        return item?.visible ? [item.id] : []
      })
      s.due = at + 200
    },
    advance(s, now: number) {
      if (now < s.due) return
      s.due = Infinity
      if (
        s.published.length === s.collected.length &&
        s.collected.every((id, i) => s.published[i] === id)
      )
        return
      s.published = s.collected
      return { _tag: "publish", ids: s.published }
    },
    unmount(s) {
      s.mounted = s.pending = false
      s.due = Infinity
      s.observed.clear()
    },
  },
}).runs(({ mutate, rename, report, frame, advance, unmount }) => {
  const a = { key: "first", id: "A" },
    b = { key: "second", id: "B" },
    renamed = { ...a, id: "B" }
  const show = report({ key: a.key, visible: true }),
    collect = [mutate([a]), show, frame(0)] as const
  return {
    Order: [
      [
        mutate([a, b]),
        report({ key: b.key, visible: true }),
        show,
        frame(0),
        { collected: ["A", "B"], $outputs: [{ _tag: "frame" }] },
      ],
      [advance(200), { published: ["A", "B"] }],
    ],
    Flicker: [
      [
        ...collect,
        report({ key: a.key, visible: false }),
        frame(100),
        advance(300),
        { published: [], $outputs: [{ _tag: "frame" }, { _tag: "frame" }] },
      ],
    ],
    Reuse: [
      [...collect, advance(200), rename(renamed), { published: ["A"] }],
      [
        mutate([renamed, { key: "other", id: "" }]),
        frame(300),
        advance(500),
        { published: ["A"], $outputs: [{ _tag: "frame" }] },
      ],
    ],
    Teardown: [[...collect, unmount(), advance(200), { published: [], due: Infinity }]],
  }
})
