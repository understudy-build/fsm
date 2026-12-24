import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Attempt = "idle" | "waiting" | "failed"
cases("connections/consent", {
  initial: {
    starting: false,
    tab: false,
    checking: false,
    settings: "idle" as Attempt,
    wizard: "idle" as Attempt | "confirmed",
  },
  steps: {
    connect(s, blocked = false) {
      if (s.starting) return
      s.starting = true
      s.tab = !blocked
      s.settings = s.wizard = "waiting"
      return [{ _tag: "blank" }, { _tag: "getUrl" }]
    },
    url(s, url: string | null) {
      s.starting = false
      if (url) return { _tag: "navigate", window: s.tab ? "tab" : "current", url }
      s.settings = s.wizard = "failed"
      const close = s.tab
      s.tab = false
      return [...(close ? [{ _tag: "close" }] : []), { _tag: "failure", reason: "url" }]
    },
    focus(s) {
      if ((s.settings !== "waiting" && s.wizard !== "waiting") || s.checking) return
      s.checking = true
      return { _tag: "refetch" }
    },
    result(s, result: "connected" | "empty" | "error") {
      s.checking = false
      if (result !== "connected") {
        s.settings = s.wizard = "failed"
        return { _tag: "failure", reason: result }
      }
      const notices = []
      if (s.wizard !== "idle") {
        s.wizard = "confirmed"
        notices.push({ _tag: "confirm" })
      }
      if (s.settings !== "idle") {
        s.settings = "idle"
        notices.push({ _tag: "success" })
      }
      return notices
    },
    pauseEnded(s) {
      if (s.wizard !== "confirmed") return
      s.wizard = "idle"
      return { _tag: "advance" }
    },
  },
}).runs(({ connect, url, focus, result }) => {
  const begin = [{ _tag: "blank" }, { _tag: "getUrl" }]
  const consent = "https://accounts.example/consent"
  const navigate = { _tag: "navigate", window: "tab", url: consent }
  const lookup = { _tag: "refetch" },
    failure = { _tag: "failure", reason: "empty" }
  return {
    Double: [[connect(), connect(), { $outputs: begin, starting: true }]],
    Early: [
      [
        connect(),
        focus(),
        result("empty"),
        {
          settings: "failed",
          wizard: "failed",
          starting: true,
          $outputs: [...begin, lookup, failure],
        },
      ],
      [url(consent), focus(), { checking: false, $outputs: [navigate] }],
    ],
    During: [
      [
        connect(),
        url(consent),
        focus(),
        focus(),
        result("empty"),
        { checking: false, settings: "failed", $outputs: [...begin, navigate, lookup, failure] },
      ],
    ],
    Success: [
      [
        connect(),
        url(consent),
        focus(),
        result("connected"),
        {
          wizard: "confirmed",
          settings: "idle",
          $outputs: [...begin, navigate, lookup, { _tag: "confirm" }, { _tag: "success" }],
        },
      ],
    ],
  }
})

type Host = {
  submitting: boolean
  seen: boolean
  dialog: "none" | "credentials" | "picker"
  busy: boolean
  done: boolean
  mounted: boolean
}
const host: Host = {
  submitting: false,
  seen: false,
  dialog: "none",
  busy: false,
  done: false,
  mounted: false,
}
function finish(s: Host) {
  if (s.done) return []
  s.done = true
  s.busy = false
  return [{ _tag: "done" }]
}
cases("connections/dialogs", {
  initial: host,
  steps: {
    mount(s, kind: "credentials" | "widget") {
      if (s.mounted) return
      s.mounted = true
      if (kind === "credentials") {
        s.dialog = "credentials"
        s.seen = true
        return
      }
      return { _tag: "launch" }
    },
    dismiss(s) {
      s.dialog = "none"
    },
    visibility(s) {
      if (s.dialog !== "none") {
        s.seen = true
        return
      }
      if (s.seen && !s.submitting) return finish(s)
      return
    },
    cancelWidget(s) {
      return finish(s)
    },
    submit(s) {
      s.busy = s.submitting = true
      return { _tag: "create" }
    },
    created(s, workspaces: string[] | null) {
      if (!workspaces) {
        s.submitting = false
        return { _tag: "error" }
      }
      s.dialog = "none"
      if (workspaces.length === 1) return { _tag: "link", workspace: workspaces[0] }
      s.dialog = "picker"
      return
    },
    pick(s, workspace: string) {
      s.dialog = "none"
      return { _tag: "link", workspace }
    },
    linked(s, ok: boolean) {
      s.submitting = false
      if (!ok) return { _tag: "error" }
      return [{ _tag: "success" }, ...finish(s)]
    },
  },
}).runs(({ mount, dismiss, visibility, submit, created, pick, linked }) => {
  const credentials = mount("credentials")
  const create = { _tag: "create" },
    link = { _tag: "link", workspace: "A" },
    done = { _tag: "done" }
  return {
    Cancel: [[credentials, dismiss(), visibility(), { done: true, $outputs: [done] }]],
    Picker: [
      [
        credentials,
        submit(),
        created(["A", "B"]),
        visibility(),
        { dialog: "picker", busy: true, $outputs: [create] },
      ],
      [
        pick("A"),
        linked(true),
        visibility(),
        { busy: false, done: true, $outputs: [link, { _tag: "success" }, done] },
      ],
    ],
    Gap: [
      [
        credentials,
        submit(),
        created(["A"]),
        visibility(),
        { dialog: "none", submitting: true, done: false, $outputs: [create, link] },
      ],
      [
        linked(false),
        {
          dialog: "none",
          busy: true,
          done: false,
          submitting: false,
          $outputs: [{ _tag: "error" }],
        },
      ],
    ],
    Widget: [
      [
        mount("widget"),
        submit(),
        created(null),
        {
          busy: true,
          seen: false,
          done: false,
          $outputs: [{ _tag: "launch" }, create, { _tag: "error" }],
        },
      ],
    ],
  }
})

type Surface = "button" | "banner" | "cards"
cases("connections/hosts", {
  initial: {
    surface: "button" as Surface,
    latest: 0,
    resolving: false,
    flow: null as string | null,
    success: false,
    progress: null as string | null,
    now: 0,
    limit: null as number | null,
    polling: false,
    sawFetch: false,
    mounted: true,
    generation: 0,
    mappings: {} as Record<string, number>,
  },
  steps: {
    start(s, { surface, id }: { surface: Surface; id: string }) {
      s.surface = surface
      s.latest++
      s.resolving = true
      return { _tag: "lookup", id, sequence: s.latest }
    },
    found(s, { sequence, id }: { sequence: number; id: string | null }) {
      if (sequence !== s.latest) return
      s.flow = id
      s.resolving = false
      s.success = false
    },
    submit(s) {
      s.progress = s.flow
      if (s.surface === "button") s.limit = s.now + 30000
    },
    success(s) {
      if (!s.flow) return
      s.success = true
      s.progress = s.flow
      if (s.surface === "button") {
        s.polling = true
        s.limit = s.now + 30000
      }
      if (s.surface === "cards") s.mappings[s.flow] = s.generation
      return { _tag: "refresh", id: s.flow }
    },
    done(s) {
      s.flow = null
      if (!s.success) s.progress = null
    },
    advance(s, ms: number) {
      s.now += ms
      if (s.limit === null || s.limit > s.now) return
      s.progress = s.limit = null
      if (!s.polling) return
      s.polling = false
      return { _tag: "warning" }
    },
    fetching(s, busy: boolean) {
      if (s.surface !== "banner" || !s.progress) return
      if (s.sawFetch && !busy) s.progress = null
      s.sawFetch = busy
    },
    mapped(s, { id, restricted }: { id: string; restricted?: boolean }) {
      if (s.progress === id) s.progress = null
      const generation = s.mappings[id]
      delete s.mappings[id]
      if (!restricted && s.mounted && generation === s.generation) return { _tag: "connected", id }
      return
    },
  },
}).runs(({ start, found, submit, success, done, advance, fetching, mapped }) => {
  const first = found({ sequence: 1, id: "A" }),
    second = found({ sequence: 2, id: "B" })
  const begin = (surface: Surface) => [start({ surface, id: "A" }), first, submit()] as const
  const another = start({ surface: "cards", id: "B" })
  return {
    Button: [
      [...begin("button"), success(), done(), { flow: null, polling: true, progress: "A" }],
      [advance(30000), { progress: null, polling: false, $outputs: [{ _tag: "warning" }] }],
    ],
    Banner: [
      [...begin("banner"), fetching(true), fetching(false), { progress: null, success: false }],
      [success(), { progress: "A", $outputs: [{ _tag: "refresh", id: "A" }] }],
    ],
    Cards: [
      [
        ...begin("cards"),
        success(),
        done(),
        another,
        second,
        submit(),
        { progress: "B" },
        mapped({ id: "A" }),
        { progress: "B", $outputs: [{ _tag: "connected", id: "A" }] },
      ],
    ],
    Lookup: [
      [
        start({ surface: "cards", id: "A" }),
        another,
        second,
        first,
        { flow: "B", resolving: false },
      ],
    ],
  }
})

type Progress = { verified: boolean; connected: boolean }
type Migration = {
  target: string | null
  progress: Progress | null
  requested: boolean | null
  stored: Record<string, string>
  leaving: boolean
}
const migration: Migration = {
  target: null,
  progress: null,
  requested: null,
  stored: {},
  leaving: false,
}
function status(s: Migration) {
  if (!s.progress) return s.target ? "not submitted" : "not started"
  if (!s.progress.verified) return s.requested ? "pending" : "unverified"
  return s.progress.connected ? "complete" : "verified"
}
function reset(s: Migration) {
  s.target = s.progress = s.requested = null
  s.stored = {
    target: JSON.stringify(s.target),
    progress: JSON.stringify(s.progress),
    requested: JSON.stringify(s.requested),
  }
  s.leaving = true
  return [{ _tag: "success" }, { _tag: "leave" }]
}
cases("connections/migration", {
  initial: migration,
  steps: {
    enter(s, target: string) {
      s.target = target
      s.stored.target = JSON.stringify(target)
    },
    lookup(s, progress: Progress | null) {
      s.progress = progress
      s.stored.progress = JSON.stringify(progress)
    },
    finish(s) {
      switch (status(s)) {
        case "pending":
        case "unverified":
          return { _tag: "verify" }
        case "verified":
          return { _tag: "register" }
        case "complete":
        case "not started":
        case "not submitted":
          return reset(s)
      }
    },
    verified(_s, ok: boolean) {
      if (ok) return { _tag: "register" }
      return
    },
    registered(s, ok: boolean) {
      if (ok) return reset(s)
      return
    },
    onboard(s) {
      if (Object.hasOwn(s.stored, "target")) return
      return [{ _tag: "notify" }, { _tag: "redirect" }, { _tag: "refresh" }]
    },
  },
}).runs(({ enter, lookup, finish, onboard }) => {
  const success = [{ _tag: "success" }, { _tag: "leave" }]
  return {
    Direct: [[finish(), { leaving: true, $outputs: success }]],
    Lookup: [[enter("A"), lookup(null), finish(), { leaving: true, $outputs: success }]],
    Verified: [
      [
        enter("A"),
        lookup({ verified: true, connected: false }),
        finish(),
        { leaving: false, $outputs: [{ _tag: "register" }] },
      ],
    ],
    Complete: [
      [
        enter("A"),
        lookup({ verified: true, connected: true }),
        finish(),
        { stored: { target: "null", progress: "null", requested: "null" }, $outputs: success },
      ],
      [onboard(), { $outputs: [] }],
    ],
  }
})

type Device = "registered" | "registering" | "destroyed" | "unregistered"
cases("connections/recovery", {
  initial: {
    device: null as Device | null,
    busy: false,
    terminal: false,
    available: true,
    attempts: 0,
  },
  steps: {
    observed(s, device: Device) {
      s.device = device
    },
    background(s) {
      s.available = false
    },
    foreground(s) {
      s.available = true
      if (s.busy || s.device === "registered" || s.device === "registering") return
      s.attempts = 0
      if (!s.device) return
      s.device = null
      return { _tag: "release" }
    },
    effect(s) {
      if (s.terminal || !s.available || s.busy) return
      if (s.device === "destroyed") {
        s.device = null
        return { _tag: "release" }
      }
      if (s.device) return
      if (s.attempts >= 5) {
        s.terminal = true
        return
      }
      s.busy = true
      return { _tag: "connect", attempt: ++s.attempts }
    },
    settle(s, ok: boolean) {
      s.busy = false
      if (ok) s.device = "registered"
    },
  },
}).runs(({ observed, background, foreground, effect, settle }) => ({
  Healthy: [
    [
      observed("registered"),
      background(),
      foreground(),
      effect(),
      { device: "registered", $outputs: [] },
    ],
  ],
  Stale: [
    [
      observed("unregistered"),
      foreground(),
      effect(),
      {
        device: null,
        busy: true,
        $outputs: [{ _tag: "release" }, { _tag: "connect", attempt: 1 }],
      },
    ],
  ],
  Exhausted: [
    [
      effect(),
      settle(false),
      ...Array.from({ length: 4 }, () => [effect(), settle(false)]).flat(),
      effect(),
      {
        terminal: true,
        attempts: 5,
        busy: false,
        $outputs: Array.from({ length: 5 }, (_, i) => ({ _tag: "connect", attempt: i + 1 })),
      },
    ],
    [foreground(), effect(), { attempts: 0, terminal: true, busy: false, $outputs: [] }],
  ],
}))

type SenderFailure = "buy" | "enable" | "save" | "mismatch" | "failure"
type Sender = {
  workspace: string
  origin: string | null
  mounted: boolean
  number: string | null
  integration: string | null
  saved: string | null
  stage: "idle" | "buy" | "enable" | "save" | "verify"
  error: null | SenderFailure
}
const sender: Sender = {
  workspace: "A",
  origin: null,
  mounted: true,
  number: null,
  integration: null,
  saved: null,
  stage: "idle",
  error: null,
}
function resume(s: Sender) {
  if (!s.number) {
    s.stage = "buy"
    return { _tag: "buy", workspace: s.origin }
  }
  if (s.origin !== s.workspace) {
    s.stage = "idle"
    return
  }
  if (!s.integration) {
    s.stage = "enable"
    return { _tag: "enable", number: s.number }
  }
  if (s.saved !== s.integration) {
    s.stage = "save"
    return { _tag: "save", integration: s.integration }
  }
  s.stage = "verify"
  return { _tag: "verify", integration: s.integration }
}
function fail(s: Sender, reason: SenderFailure) {
  s.stage = "idle"
  if (s.origin !== s.workspace) return
  s.error = reason
  return { _tag: "error", reason }
}
cases("connections/sender", {
  initial: sender,
  steps: {
    submit(s, workspace: string) {
      if (s.stage !== "idle") return
      s.origin = workspace
      s.error = null
      return resume(s)
    },
    switchWorkspace(s, workspace: string) {
      s.workspace = workspace
    },
    unmount(s) {
      s.mounted = false
    },
    bought(s, number: string | null) {
      if (s.stage !== "buy") return
      if (!number) return fail(s, "buy")
      s.number = number
      return resume(s)
    },
    enabled(s, id: string | null) {
      if (s.stage !== "enable") return
      if (!id) return fail(s, "enable")
      s.integration = id
      return resume(s)
    },
    saved(s, ok: boolean) {
      if (s.stage !== "save") return
      if (!ok) return fail(s, "save")
      s.saved = s.integration
      return resume(s)
    },
    verified(s, result: "ok" | "mismatch" | "already" | "failure") {
      if (s.stage !== "verify") return
      if (result === "mismatch" || result === "failure") return fail(s, result)
      s.number = s.integration = s.saved = null
      s.stage = "idle"
      return [{ _tag: "refresh" }, ...(s.origin === s.workspace ? [{ _tag: "success" }] : [])]
    },
  },
}).runs(({ submit, switchWorkspace, unmount, bought, enabled, saved, verified }) => {
  const start = [submit("A"), bought("N"), enabled("I")] as const
  const buy = { _tag: "buy", workspace: "A" }
  const save = { _tag: "save", integration: "I" }
  const verify = { _tag: "verify", integration: "I" }
  const setup = [buy, { _tag: "enable", number: "N" }, save]
  const done = [{ _tag: "refresh" }, { _tag: "success" }]
  return {
    Resume: [
      [
        ...start,
        saved(false),
        {
          number: "N",
          integration: "I",
          saved: null,
          error: "save",
          $outputs: [...setup, { _tag: "error", reason: "save" }],
        },
      ],
      [
        submit("A"),
        saved(true),
        verified("failure"),
        {
          saved: "I",
          error: "failure",
          $outputs: [save, verify, { _tag: "error", reason: "failure" }],
        },
      ],
      [
        submit("A"),
        verified("already"),
        { stage: "idle", number: null, error: null, $outputs: [verify, ...done] },
      ],
    ],
    Mismatch: [
      [
        ...start,
        saved(true),
        verified("mismatch"),
        {
          error: "mismatch",
          saved: "I",
          $outputs: [...setup, verify, { _tag: "error", reason: "mismatch" }],
        },
      ],
    ],
    Stale: [
      [
        switchWorkspace("B"),
        submit("A"),
        bought("N"),
        { stage: "idle", workspace: "B", $outputs: [buy] },
      ],
    ],
    Unmount: [
      [
        submit("A"),
        unmount(),
        bought("N"),
        enabled("I"),
        saved(true),
        verified("ok"),
        { mounted: false, stage: "idle", $outputs: [...setup, verify, ...done] },
      ],
    ],
  }
})
