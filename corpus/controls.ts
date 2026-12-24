import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Answer = "approve" | "reject"
cases("controls/approval", {
  initial: {
    pending: null as Answer | null,
    dialog: false,
    notice: null as "success" | "failure" | null,
    reviewing: true,
  },
  steps: {
    answer(s, decision: Answer) {
      if (s.pending) return
      s.dialog = decision === "reject"
      s.pending = decision
      return { _tag: "answer", decision }
    },
    settle(s, result: "success" | "failure" | "throw") {
      if (!s.pending || result === "throw") return
      s.notice = result
      if (s.pending === "reject") s.dialog = false
      if (result === "failure") s.pending = null
      else s.reviewing = false
    },
  },
}).runs(({ answer, settle }) => ({
  Success: [
    [answer("approve"), answer("approve"), { $outputs: [{ _tag: "answer", decision: "approve" }] }],
    [settle("success"), { reviewing: false, pending: "approve" }],
  ],
  Refusal: [
    [answer("reject"), settle("failure"), { notice: "failure", dialog: false, pending: null }],
  ],
  Throw: [
    [
      answer("reject"),
      settle("throw"),
      { notice: null, dialog: true, pending: "reject", reviewing: true },
    ],
  ],
}))

cases("controls/archive", {
  initial: {
    dialog: false,
    busy: false,
    archived: false,
    action: null as "archive" | "restore" | "save" | null,
  },
  steps: {
    open(s) {
      s.dialog = true
    },
    loadArchived(s) {
      s.archived = true
    },
    request(s, action: "archive" | "restore" | "save") {
      if (s.busy || (action === "archive" && !s.dialog)) return
      s.busy = true
      s.action = action
    },
    done(s, ok: boolean) {
      if (!ok && s.action !== "save") return
      s.busy = false
      if (s.action === "archive") {
        s.archived = true
        s.dialog = false
      }
      if (s.action === "restore") s.archived = false
      s.action = null
    },
  },
}).runs(({ open, loadArchived, request, done }) => ({
  Success: [
    [open(), request("archive"), done(true), { dialog: false, busy: false, archived: true }],
  ],
  Archive: [
    [open(), request("archive"), done(false), { dialog: true, busy: true, archived: false }],
  ],
  Restore: [
    [
      loadArchived(),
      request("restore"),
      done(false),
      { busy: true, dialog: false, archived: true },
    ],
  ],
  Save: [[request("save"), done(false), { busy: false }]],
}))

type Task = { name: string; finished?: boolean; always?: boolean; unavailable?: boolean }
cases("controls/checklist", {
  initial: {
    attempted: false,
    saved: null as number | null,
    creating: false,
  },
  steps: {
    loaded(s, count: number) {
      s.saved = count
    },
    evaluate(s, catalog: Task[]) {
      if (s.attempted || s.saved || s.creating) return
      s.attempted = true
      const tasks = catalog.filter((t) => !t.unavailable && (!t.finished || t.always))
      if (!tasks.length) return
      s.creating = true
      return { _tag: "create", tasks: tasks.map(({ name }) => ({ name, finishedAt: null })) }
    },
    settle(s, ok: boolean) {
      if (!s.creating) return
      s.creating = false
      if (ok) {
        s.saved = (s.saved ?? 0) + 1
        return { _tag: "invalidate" }
      }
      return { _tag: "log" }
    },
  },
}).runs(({ loaded, evaluate, settle }) => {
  const tasks = [{ name: "profile" }]
  const create = { _tag: "create" as const, tasks: [{ name: "profile", finishedAt: null }] }
  return {
    Early: [
      [evaluate(tasks), { creating: true, $outputs: [create], saved: null }],
      [loaded(1), settle(true), { saved: 2, $outputs: [{ _tag: "invalidate" }] }],
    ],
    Empty: [
      [
        evaluate([{ name: "profile", unavailable: true }]),
        evaluate(tasks),
        { attempted: true, $outputs: [] },
      ],
    ],
    Failure: [
      [
        evaluate(tasks),
        settle(false),
        evaluate(tasks),
        { creating: false, $outputs: [create, { _tag: "log" }] },
      ],
    ],
    Existing: [[loaded(1), evaluate(tasks), { $outputs: [] }]],
  }
})

type View = { id: string; name: string }
cases("controls/columns", {
  initial: {
    open: true,
    loading: false,
    changed: false,
    saved: null as View | null,
    columns: ["a", "b"],
    sequence: 0,
  },
  steps: {
    load(s, view: View) {
      s.saved = view
    },
    layout(s, columns: string[]) {
      s.columns = columns
      s.changed = true
    },
    save(s) {
      s.loading = true
      const view = s.saved ?? {
        id: s.changed ? "view-" + ++s.sequence : "fallback",
        name: "",
      }
      return { _tag: "persist", ...view, columns: s.columns }
    },
    settle(s, ok: boolean) {
      if (ok) {
        s.open = false
        s.loading = false
      }
    },
  },
}).runs(({ load, layout, save, settle }) => ({
  Fallback: [
    [
      layout(["b", "a"]),
      save(),
      { $outputs: [{ _tag: "persist", id: "view-1", name: "", columns: ["b", "a"] }] },
    ],
    [settle(true), { open: false, loading: false }],
  ],
  Existing: [
    [
      load({ id: "42", name: "Sales" }),
      layout(["b"]),
      save(),
      { $outputs: [{ _tag: "persist", id: "42", name: "Sales", columns: ["b"] }] },
    ],
  ],
  Failure: [[layout(["a"]), save(), settle(false), { columns: ["a"], open: true, loading: true }]],
}))

cases("controls/draft-link", {
  initial: {
    link: "A",
    icon: "regenerate" as "regenerate" | "spinner" | "check",
    copies: [] as string[],
    now: 0,
    deadline: 0,
  },
  steps: {
    regenerate(s) {
      if (s.icon === "regenerate") s.icon = "spinner"
    },
    generated(s, link: string | null) {
      if (!link) return
      s.link = link
      s.copies.push(link)
      s.icon = "check"
      s.deadline = s.now + 2000
    },
    clipboard(s, _success: boolean) {
      s.copies.shift()
    },
    advance(s, ms: number) {
      s.now += ms
      if (s.icon === "check" && s.now >= s.deadline) s.icon = "regenerate"
    },
  },
}).runs(({ regenerate, generated, clipboard, advance }) => ({
  Replace: [
    [regenerate(), generated("B"), { link: "B", copies: ["B"], icon: "check" }],
    [advance(2000), { icon: "regenerate", copies: ["B"] }],
  ],
  Clipboard: [
    [regenerate(), generated("B"), clipboard(false), { icon: "check", deadline: 2000, copies: [] }],
  ],
  Failure: [[regenerate(), generated(null), advance(10000), { icon: "spinner", link: "A" }]],
}))

type Enrollment = "closed" | "old" | "scan" | "code" | "recovery" | "finished"
type Work = "fetch" | "image" | "validate" | "secret" | "codes"
cases("controls/enrollment", {
  initial: {
    screen: "closed" as Enrollment,
    required: false,
    busy: null as Work | null,
    error: null as Work | null,
    fetches: 0,
    secret: false,
    enabled: false,
    acknowledged: false,
  },
  steps: {
    open(s, options: { required?: boolean; replace?: boolean }) {
      if (s.screen !== "closed") return
      s.required = !!options.required
      s.error = null
      s.busy = "fetch"
      s.fetches++
      s.screen = options.replace ? "old" : "scan"
    },
    complete(s, ok: boolean) {
      const step = s.busy
      s.busy = null
      if (!ok) {
        s.error = step
        return
      }
      switch (step) {
        case "fetch":
          s.busy = "image"
          break
        case "validate":
          if (s.screen === "old") s.screen = "scan"
          else s.busy = "secret"
          break
        case "secret":
          s.secret = true
          s.busy = "codes"
          break
        case "codes":
          s.enabled = true
          s.screen = "recovery"
          break
        case "image":
        case null:
          break
      }
    },
    next(s, code?: string) {
      if (s.busy || s.error) return
      if (s.screen === "scan") s.screen = "code"
      else if ((s.screen === "old" || s.screen === "code") && code) s.busy = "validate"
      else if (s.screen === "recovery" && s.acknowledged) s.screen = "finished"
    },
    acknowledge(s) {
      s.acknowledged = true
    },
    close(s) {
      if (!s.required) s.screen = "closed"
    },
  },
}).runs(({ open, complete, next, close }) => {
  const save = [
    open({}),
    complete(true),
    complete(true),
    next(),
    next("123456"),
    complete(true),
    complete(true),
  ] as const
  return {
    Enroll: [
      [...save, complete(true), next(), { screen: "recovery", enabled: true, acknowledged: false }],
    ],
    Partial: [
      [...save, complete(false), { secret: true, enabled: false, screen: "code", error: "codes" }],
    ],
    Required: [
      [
        open({ required: true }),
        complete(false),
        next(),
        close(),
        { screen: "scan", busy: null, error: "fetch", fetches: 1 },
      ],
    ],
    Optional: [
      [open({}), complete(false), close(), open({}), { busy: "fetch", error: null, fetches: 2 }],
    ],
  }
})

cases("controls/filter", {
  initial: {
    loading: false,
    pending: [] as string[],
    options: ["initial"],
    fixed: false,
  },
  steps: {
    mountFixed(s, values: string[]) {
      s.fixed = true
      s.options = values
    },
    search(s, query: string) {
      if (!s.fixed) {
        s.loading = true
        s.pending.push(query)
      }
    },
    settle(s, { query, data }: { query: string; data: string[] | "cancel" | "reject" }) {
      s.pending = s.pending.filter((q) => q !== query)
      if (data === "reject") return
      s.loading = false
      if (data !== "cancel") s.options = data
    },
  },
}).runs(({ mountFixed, search, settle }) => ({
  Cancel: [
    [
      search("A"),
      search("B"),
      settle({ query: "A", data: "cancel" }),
      { loading: false, pending: ["B"], options: ["initial"] },
    ],
    [settle({ query: "B", data: ["B"] }), { options: ["B"], loading: false, pending: [] }],
  ],
  Failure: [[search("A"), settle({ query: "A", data: "reject" }), { loading: true, pending: [] }]],
  Fixed: [[mountFixed(["yes"]), search(""), { pending: [], loading: false, options: ["yes"] }]],
}))

type Action = { id: string; external?: boolean }
cases("controls/search", {
  initial: {
    selected: "A",
    loading: false,
    pending: null as string | null,
    cancelled: [] as string[],
    options: ["A"],
    notices: 0,
  },
  steps: {
    query(s, name: string) {
      if (s.pending !== null) s.cancelled.push(s.pending)
      s.pending = name
      s.loading = true
      s.options = []
    },
    result(s, items: Action[] | null) {
      s.pending = null
      if (!items) {
        s.notices++
        return
      }
      s.loading = false
      s.options = [...new Set([s.selected, ...items.filter((a) => !a.external).map((a) => a.id)])]
    },
  },
}).runs(({ query, result }) => ({
  Empty: [[query("x"), result([]), { loading: false, options: ["A"] }]],
  Failure: [
    [query("a"), result(null), { loading: true, notices: 1, options: [] }],
    [query("b"), result([{ id: "B" }]), { loading: false, options: ["A", "B"] }],
  ],
  Cancel: [
    [
      query("a"),
      query("b"),
      result([{ id: "B" }, { id: "C", external: true }]),
      { cancelled: ["a"], options: ["A", "B"] },
    ],
  ],
}))

cases("controls/sign-in", {
  initial: {
    provider: "email",
    enabled: true,
    counting: false,
    confirm: null as number | null,
  },
  steps: {
    loadDisabled(s) {
      s.enabled = false
    },
    toggle(s) {
      if (s.counting) return
      if (!s.enabled) return { _tag: "write", enabled: true }
      s.counting = true
      return { _tag: "count" }
    },
    counts(s, counts: Record<string, number> | null) {
      if (!counts) return
      s.counting = false
      const count = counts[s.provider] ?? 0
      if (count > 0) {
        s.confirm = count
        return
      }
      return { _tag: "write", enabled: false }
    },
    respond(s, ok: boolean) {
      const confirmed = s.confirm && ok
      s.confirm = null
      if (confirmed) return { _tag: "write", enabled: false }
      return
    },
  },
}).runs(({ loadDisabled, toggle, counts, respond }) => ({
  Affected: [
    [toggle(), counts({ email: 4 }), { confirm: 4, $outputs: [{ _tag: "count" }] }],
    [respond(true), { confirm: null, $outputs: [{ _tag: "write", enabled: false }] }],
  ],
  Missing: [
    [
      toggle(),
      counts({}),
      { confirm: null, $outputs: [{ _tag: "count" }, { _tag: "write", enabled: false }] },
    ],
  ],
  Denied: [
    [
      toggle(),
      counts(null),
      toggle(),
      { counting: true, confirm: null, $outputs: [{ _tag: "count" }] },
    ],
  ],
  Enable: [[loadDisabled(), toggle(), { $outputs: [{ _tag: "write", enabled: true }] }]],
}))
