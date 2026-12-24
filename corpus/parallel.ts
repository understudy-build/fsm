import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Check = { cut: number; text: string }
const full = { cut: 1, text: "short" }
cases("original/parallel/captions", {
  initial: {
    ...full,
    exporting: null as number | null,
    video: null as number | null,
    checking: null as Check | null,
    checked: null as Check | null,
    uploads: [] as Check[],
  },
  steps: {
    render(s) {
      s.video = null
      s.exporting = s.cut
    },
    rendered(s) {
      s.video = s.exporting
      s.exporting = null
    },
    validate(s) {
      s.checked = null
      s.checking = { cut: s.cut, text: s.text }
    },
    accept(s) {
      s.checked = s.checking
      s.checking = null
    },
    trim(s) {
      s.cut++
      s.video = null
      s.checked = null
    },
    edit(s, text: string) {
      s.text = text
      s.checked = null
    },
    publish(s) {
      if (s.video && s.checked) s.uploads.push({ cut: s.video, text: s.text })
    },
  },
}).runs(({ render, rendered, validate, accept, trim, edit, publish }) => ({
  Either: [
    [
      validate(),
      accept(),
      publish(),
      { uploads: [], checked: full },
      render(),
      rendered(),
      publish(),
      { uploads: [full], checked: full, video: 1 },
    ],
  ],
  Trim: [
    [validate(), trim(), render(), rendered(), { video: 2, checked: null, checking: full }],
    [accept(), publish(), { uploads: [{ cut: 2, text: "short" }], checked: full }],
  ],
  Edit: [
    [
      render(),
      rendered(),
      validate(),
      edit("too long"),
      accept(),
      publish(),
      { uploads: [{ cut: 1, text: "too long" }], checked: full },
    ],
  ],
}))

const mix = { mic: true, camera: false, share: false }
const offline = { mic: false, camera: false, share: false }
const meeting = {
  preview: { ...mix },
  room: { ...mix },
  recording: null as typeof mix | null,
  picker: false,
  online: true,
}
function change(s: typeof meeting, change: Partial<typeof mix>) {
  Object.assign(s.preview, change)
  if (s.online) Object.assign(s.room, change)
  if (s.recording) Object.assign(s.recording, change)
}
cases("original/parallel/conference", {
  initial: meeting,
  steps: {
    toggle(s, track: "mic" | "camera") {
      change(s, { [track]: !s.preview[track] })
    },
    share(s) {
      s.picker = true
    },
    grant(s, accepted: boolean) {
      if (s.picker && accepted) change(s, { share: true })
      s.picker = false
    },
    record(s) {
      s.recording = { ...s.preview }
    },
    drop(s) {
      s.online = false
      s.room = { ...offline }
    },
    restore(s) {
      s.online = true
      const { mic, camera } = s.preview
      s.room = { mic, camera, share: false }
    },
    stop(s) {
      change(s, { share: false })
    },
  },
}).runs(({ toggle, share, grant, record, drop, restore, stop }) => {
  const muted = { mic: false, camera: true, share: true }
  const all = { ...muted, mic: true }
  return {
    Local: [
      [
        record(),
        toggle("camera"),
        share(),
        grant(true),
        toggle("mic"),
        { room: muted, recording: muted },
      ],
    ],
    Reconnect: [
      [
        share(),
        grant(true),
        record(),
        drop(),
        toggle("camera"),
        { room: offline, recording: all, preview: all },
      ],
      [restore(), { room: { ...mix, camera: true }, preview: all, recording: all }],
    ],
    Picker: [
      [share(), drop(), grant(true), { preview: { ...mix, share: true }, room: offline }],
      [restore(), { room: mix }, stop(), share(), grant(true), { room: { ...mix, share: true } }],
    ],
  }
})

type Station = "hot" | "drink"
cases("original/parallel/kitchen", {
  initial: {
    revision: { hot: 1, drink: 1 },
    done: { hot: 0, drink: 0 },
    signals: [] as Station[],
    ready: { hot: false, drink: false },
    required: ["hot", "drink"] as Station[],
    notice: null as Station | null,
    closed: false,
  },
  steps: {
    finish(s, id: Station) {
      s.done[id] = s.revision[id]
      s.signals.push(id)
    },
    deliver(s, id: Station) {
      const i = s.signals.indexOf(id)
      if (i === -1) return
      s.signals.splice(i, 1)
      s.ready[id] = true
      if (!s.notice && s.required.every((key) => s.ready[key])) s.notice = id
    },
    amend(s) {
      s.revision.hot++
      s.ready.hot = false
    },
    removeDrink(s) {
      s.required = s.required.filter((station) => station !== "drink")
    },
    collect(s) {
      if (s.notice) {
        s.notice = null
        s.closed = true
      }
    },
  },
}).runs(({ finish, deliver, amend, removeDrink }) => ({
  Pair: [
    [
      finish("drink"),
      deliver("drink"),
      { notice: null },
      finish("hot"),
      deliver("hot"),
      { notice: "hot", ready: { hot: true, drink: true } },
    ],
  ],
  Amend: [
    [
      finish("hot"),
      amend(),
      finish("drink"),
      deliver("drink"),
      { notice: null, ready: { hot: false, drink: true } },
    ],
    [deliver("hot"), { notice: "hot", done: { hot: 1, drink: 1 }, revision: { hot: 2, drink: 1 } }],
  ],
  Remove: [
    [
      finish("hot"),
      deliver("hot"),
      removeDrink(),
      { notice: null, required: ["hot"], ready: { hot: true, drink: false } },
    ],
  ],
}))

function player() {
  return { map: false, ready: false }
}
const lobby = {
  roster: { A: player(), B: player() } as Record<string, ReturnType<typeof player>>,
  now: 0,
  due: null as number | null,
  match: [] as string[],
}
function check(s: typeof lobby) {
  if (s.due === null && Object.values(s.roster).every((p) => p.map && p.ready)) s.due = s.now + 5
}
cases("original/parallel/lobby", {
  initial: lobby,
  steps: {
    load(s, id: string) {
      s.roster[id]!.map = true
      check(s)
    },
    ready(s, id: string) {
      s.roster[id]!.ready = true
      check(s)
    },
    withdraw(s, id: string) {
      s.roster[id]!.ready = false
      s.due = null
    },
    join(s, id: string) {
      s.roster[id] = player()
    },
    leave(s, id: string) {
      delete s.roster[id]
      check(s)
    },
    advance(s, now: number) {
      s.now = now
      if (s.due !== null && s.due <= now) {
        s.match = Object.keys(s.roster)
        s.due = null
      }
    },
  },
}).runs(({ load, ready, withdraw, join, leave, advance }) => {
  const clicks = [ready("A"), ready("B"), load("A")] as const
  const countdown = [...clicks, load("B")] as const
  return {
    "Ready first": [
      [...clicks, { due: null, match: [] }],
      [load("B"), advance(5), { match: ["A", "B"] }],
    ],
    Arrival: [
      [
        ...countdown,
        advance(4),
        join("C"),
        { due: 5 },
        advance(5),
        {
          match: ["A", "B", "C"],
          roster: { A: { map: true, ready: true }, B: { map: true, ready: true }, C: player() },
        },
      ],
    ],
    Withdraw: [
      [
        ...countdown,
        advance(2),
        withdraw("B"),
        { due: null },
        leave("B"),
        { due: 7, roster: { A: { map: true, ready: true } } },
      ],
    ],
  }
})

type Source = "directions" | "speech"
cases("original/parallel/mixing", {
  initial: {
    volume: 80,
    saved: {} as Partial<Record<Source, number>>,
  },
  steps: {
    begin(s, source: Source) {
      s.saved[source] = s.volume
      s.volume = Math.min(s.volume, source === "directions" ? 30 : 15)
    },
    end(s, source: Source) {
      const restore = s.saved[source]
      if (restore === undefined) return
      s.volume = restore
      delete s.saved[source]
    },
    adjust(s, volume: number) {
      s.volume = volume
    },
  },
}).runs(({ begin, end, adjust }) => ({
  Stack: [
    [
      begin("directions"),
      { volume: 30 },
      begin("speech"),
      { volume: 15 },
      end("speech"),
      { volume: 30 },
      end("directions"),
      { volume: 80 },
    ],
  ],
  Overlap: [
    [
      begin("directions"),
      begin("speech"),
      end("directions"),
      { volume: 80, saved: { speech: 30 } },
    ],
    [end("speech"), { volume: 30, saved: {} }],
  ],
  Manual: [[begin("speech"), adjust(45), { volume: 45 }, end("speech"), { volume: 80 }]],
}))

type Flag = "packed" | "paid"
cases("original/parallel/packing", {
  initial: {
    packed: false,
    paid: false,
    label: null as string | null,
    pending: false,
    error: false,
  },
  steps: {
    ready(s, flag: Flag) {
      s[flag] = true
      if (s.paid && s.packed && !s.pending && !s.label) {
        s.pending = true
        return { _tag: "label" as const }
      }
      return
    },
    clear(s, flag: Flag) {
      s[flag] = false
      s.label = null
    },
    respond(s, label: string | null) {
      if (!s.pending) return
      s.pending = false
      s.label = label
      s.error = label === null
    },
    scan(s) {
      if (s.label) return { _tag: "dispatch" as const, label: s.label }
      return
    },
  },
}).runs(({ ready, clear, respond, scan }) => ({
  Overlap: [
    [
      ready("paid"),
      ready("packed"),
      respond("L"),
      scan(),
      { label: "L", $outputs: [{ _tag: "label" }, { _tag: "dispatch", label: "L" }] },
    ],
  ],
  Reverse: [
    [
      ready("packed"),
      ready("paid"),
      clear("paid"),
      { paid: false, pending: true, label: null, $outputs: [{ _tag: "label" }] },
    ],
    [respond("L"), scan(), { paid: false, $outputs: [{ _tag: "dispatch", label: "L" }] }],
  ],
  Retry: [
    [
      ready("packed"),
      ready("paid"),
      respond(null),
      { paid: true, packed: true, error: true, pending: false, $outputs: [{ _tag: "label" }] },
    ],
    [clear("packed"), ready("packed"), { pending: true, $outputs: [{ _tag: "label" }] }],
  ],
}))

type Device = "A" | "B"
cases("original/parallel/pairing", {
  initial: {
    local: { A: "code", B: "code" },
    accepted: { A: false, B: false },
    status: "pending",
    now: 0,
  },
  steps: {
    confirm(s, id: Device) {
      s.local[id] = "waiting"
      return { _tag: "send" as const, id }
    },
    deliver(s, id: Device) {
      if (s.now >= 60 || s.local[id] !== "waiting") return
      s.accepted[id] = true
      if (s.accepted.A && s.accepted.B) s.status = "linked"
    },
    advance(s, now: number) {
      s.now = now
      if (now < 60) return
      if (s.status === "pending") s.status = "rejected"
      for (const id of ["A", "B"] as const) if (s.local[id] === "waiting") s.local[id] = "expired"
    },
    notify(s, id: Device) {
      if (s.local[id] === "expired" || s.status === "pending") return
      s.local[id] = s.status === "linked" ? "connected" : "expired"
    },
  },
}).runs(({ confirm, deliver, advance, notify }) => ({
  Together: [
    [
      confirm("A"),
      confirm("B"),
      {
        local: { A: "waiting", B: "waiting" },
        $outputs: [
          { _tag: "send", id: "A" },
          { _tag: "send", id: "B" },
        ],
      },
      deliver("A"),
      deliver("B"),
      notify("A"),
      notify("B"),
      { local: { A: "connected", B: "connected" }, status: "linked" },
    ],
  ],
  Late: [
    [
      confirm("A"),
      confirm("B"),
      advance(59),
      deliver("A"),
      deliver("B"),
      notify("A"),
      { local: { A: "connected", B: "waiting" }, status: "linked" },
      advance(60),
      { local: { A: "connected", B: "expired" } },
    ],
    [advance(61), notify("B"), { local: { A: "connected", B: "expired" }, status: "linked" }],
  ],
  Missing: [
    [
      confirm("A"),
      deliver("A"),
      advance(60),
      { status: "rejected", accepted: { A: true, B: false } },
    ],
  ],
}))

cases("original/parallel/projection", {
  initial: {
    local: 1,
    buffer: { A: 1, B: 1 },
    show: { A: 1, B: 1 },
    ready: new Set<Device>(),
    error: null as Device | null,
    requests: { A: [] as number[], B: [] as number[] },
  },
  steps: {
    select(s, slide: number) {
      s.local = slide
      s.ready.clear()
      s.requests.A.push(slide)
      s.requests.B.push(slide)
    },
    finish(s, { id, slide }: { id: Device; slide: number }) {
      const queue = s.requests[id]
      const i = queue.indexOf(slide)
      if (i < 0) return
      queue.splice(i, 1)
      s.buffer[id] = slide
      s.ready.add(id)
      if (s.ready.size === 2) {
        s.show = { ...s.buffer }
        s.ready.clear()
      }
    },
    fail(s, id: Device) {
      s.requests[id].shift()
      s.error = id
    },
  },
}).runs(({ select, finish, fail }) => ({
  Normal: [
    [
      select(2),
      { local: 2, show: { A: 1, B: 1 } },
      finish({ id: "B", slide: 2 }),
      { show: { A: 1, B: 1 } },
      finish({ id: "A", slide: 2 }),
      { local: 2, show: { A: 2, B: 2 } },
    ],
  ],
  Supersede: [
    [
      select(2),
      select(3),
      finish({ id: "A", slide: 2 }),
      finish({ id: "B", slide: 3 }),
      { show: { A: 2, B: 3 }, local: 3 },
    ],
    [
      finish({ id: "B", slide: 2 }),
      finish({ id: "A", slide: 3 }),
      { show: { A: 3, B: 2 }, local: 3 },
    ],
  ],
  Failure: [
    [
      select(2),
      finish({ id: "A", slide: 2 }),
      fail("B"),
      { local: 2, show: { A: 1, B: 1 }, error: "B" },
    ],
  ],
}))
