import { suite } from "./suite.js"

export const { cases, examples } = suite()

const session = {
  owner: "A",
  tabs: { A: 1, B: 1, C: 1 } as Record<string, number>,
  queue: [] as string[],
  deadline: null as number | null,
}
function grant(s: typeof session) {
  s.deadline = null
  s.owner = s.queue.shift() ?? ""
}
cases("original/workflows/handover", {
  initial: session,
  steps: {
    request(s, id: string) {
      if (!s.owner) s.owner = id
      else if (s.owner !== id && !s.queue.includes(id)) s.queue.push(id)
    },
    release(s, id: string) {
      if (s.owner === id) grant(s)
    },
    connect(s, id: string) {
      s.tabs[id] = (s.tabs[id] ?? 0) + 1
      if (s.owner === id) s.deadline = null
    },
    disconnect(s, { id, at }: { id: string; at: number }) {
      if (!s.tabs[id] || --s.tabs[id]) return
      if (s.owner === id) s.deadline = at + 15
      else s.queue = s.queue.filter((name) => name !== id)
    },
    cancel(s, id: string) {
      s.queue = s.queue.filter((name) => name !== id)
    },
    tick(s, now: number) {
      if (s.deadline !== null && now >= s.deadline) grant(s)
    },
  },
}).runs(({ request, release, connect, disconnect, cancel, tick }) => {
  const drop = disconnect({ id: "A", at: 0 })
  return {
    Order: [[request("B"), request("B"), request("C"), release("A"), { owner: "B", queue: ["C"] }]],
    Grace: [[request("B"), drop, tick(14), connect("A"), tick(16), { owner: "A", deadline: null }]],
    "Two tabs": [[connect("A"), drop, tick(20), { owner: "A", deadline: null }]],
    Cancel: [[request("B"), request("C"), drop, cancel("B"), tick(15), { owner: "C" }]],
  }
})

// One item in each of two rooms is sufficient to cross the room boundary.
const rooms = [1, 1]
const inspection = {
  room: 1,
  item: 1,
  visits: 1,
  page: "reading",
  checkpoint: null as [number, number] | null,
  readings: {} as Record<string, number>,
  photos: {} as Record<string, string>,
  complete: [] as string[],
}
const key = (s: typeof inspection) => s.room + "/" + s.item
cases("original/workflows/inspection", {
  initial: inspection,
  steps: {
    read(s, n: number) {
      if (s.page === "reading") {
        s.readings[key(s)] = n
        s.page = "photo"
      }
    },
    attach(s, id: string) {
      if (s.page === "photo") {
        s.photos[key(s)] = id
        s.page = "review"
      }
    },
    approve(s) {
      if (s.page !== "review") return
      s.complete.push(key(s))
      if (++s.item > rooms[s.room - 1]!) {
        s.item = 1
        s.room++
      }
      if (s.room > rooms.length) {
        s.page = "done"
        s.checkpoint = null
        return
      }
      s.page = "reading"
      s.visits++
    },
    pause(s) {
      s.checkpoint = [s.room, s.item]
      s.page = "hidden"
    },
    resume(s) {
      if (s.checkpoint) {
        ;[s.room, s.item] = s.checkpoint
        s.page = "reading"
        s.visits++
      }
    },
  },
}).runs(({ read, attach, approve, pause, resume }) => {
  const review = [read(5), attach("P")] as const
  return {
    Resume: [
      [...review, pause(), resume(), { page: "reading", visits: 2, readings: { "1/1": 5 } }],
      [read(5), { page: "photo", photos: { "1/1": "P" }, complete: [] }],
    ],
    Boundary: [[...review, approve(), pause(), resume(), { room: 2, item: 1, checkpoint: [2, 1] }]],
    Finish: [
      [
        ...review,
        approve(),
        pause(),
        resume(),
        ...review,
        approve(),
        { page: "done", checkpoint: null },
      ],
    ],
  }
})

cases("original/workflows/quorum", {
  initial: { revision: 1, votes: {} as Record<string, boolean>, status: "review" },
  steps: {
    edit(s) {
      if (s.status !== "published") {
        s.revision++
        s.votes = {}
        s.status = "review"
      }
    },
    vote(s, { by, yes }: { by: string; yes: boolean }) {
      if (s.status !== "review") return
      s.votes[by] = yes
      if (!yes) s.status = "frozen"
      else if (Object.keys(s.votes).length >= 2) s.status = "published"
    },
  },
}).runs(({ edit, vote }) => {
  const approve = (by: string) => vote({ by, yes: true }),
    a = approve("A"),
    b = approve("B")
  return {
    Repeat: [
      [a, a, { votes: { A: true }, status: "review" }],
      [b, { revision: 1, status: "published" }],
    ],
    Veto: [
      [a, vote({ by: "C", yes: false }), b, { status: "frozen", votes: { A: true, C: false } }],
      [edit(), b, approve("C"), { revision: 2, status: "published" }],
    ],
    Stale: [[edit(), b, a, { revision: 2, status: "published", votes: { A: true, B: true } }]],
  }
})

const log = { ledger: [] as number[], offset: 0, running: [1, 2], next: 3 }
function dispatch(s: typeof log) {
  while (s.running.length < 2 && s.next <= 3) s.running.push(s.next++)
}
cases("original/workflows/redelivery", {
  initial: log,
  steps: {
    append(s, n: number) {
      if (s.running.includes(n)) s.ledger.push(n)
    },
    acknowledge(s, n: number) {
      s.offset = Math.max(s.offset, n)
      s.running = s.running.filter((id) => id !== n)
      dispatch(s)
    },
    restart(s) {
      s.running = []
      s.next = s.offset + 1
      dispatch(s)
    },
  },
}).runs(({ append, acknowledge, restart }) => {
  const finish = (n: number) => [append(n), acknowledge(n)] as const
  return {
    Ordered: [
      [...finish(1), ...finish(2), ...finish(3), restart(), { ledger: [1, 2, 3], running: [] }],
    ],
    Gap: [[...finish(2), restart(), { ledger: [2], running: [3] }]],
    Duplicate: [[append(1), restart(), { running: [1, 2] }, ...finish(1), { ledger: [1, 1] }]],
    Late: [[...finish(2), ...finish(1), { ledger: [2, 1], offset: 2 }]],
  }
})

cases("original/workflows/scan-station", {
  initial: { order: "A" as "A" | "B" | null, packed: { A: 0, B: 0 }, last: -Infinity },
  steps: {
    open(s, id: "A" | "B") {
      s.order = id
    },
    scan(s, { code, at }: { code: string; at: number }) {
      if (!s.order || (code === "X" && at - s.last < 300)) return
      if (code !== "X" || s.packed[s.order] === 2) return { _tag: "invalid", code }
      s.last = at
      if (++s.packed[s.order] === 2) return { _tag: "ready" }
      return
    },
    seal(s) {
      if (s.order && s.packed[s.order] === 2) s.order = null
    },
  },
}).runs(({ open, scan, seal }) => {
  const x = (at: number) => scan({ code: "X", at })
  return {
    Bounce: [
      [x(0), x(100), x(299), { packed: { A: 1, B: 0 } }],
      [x(300), { packed: { A: 2, B: 0 }, $outputs: [{ _tag: "ready" }] }],
    ],
    Cross: [[x(0), x(300), seal(), open("B"), x(550), { order: "B", packed: { A: 2, B: 0 } }]],
    Unknown: [
      [
        x(0),
        scan({ code: "Y", at: 150 }),
        x(200),
        { packed: { A: 1, B: 0 }, $outputs: [{ _tag: "invalid", code: "Y" }] },
      ],
    ],
  }
})

const seat = { occupant: "D", queue: ["A", "B", "C"], offer: "", expires: 0 }
function vacancy(s: typeof seat, now: number) {
  s.offer = s.queue.shift() ?? ""
  s.expires = s.offer ? now + 5 : 0
}
cases("original/workflows/waiting-list", {
  initial: seat,
  steps: {
    cancel(s, now: number) {
      s.occupant = ""
      vacancy(s, now)
    },
    accept(s, id: string) {
      if (id === s.offer) {
        s.occupant = id
        s.offer = ""
        s.expires = 0
      }
    },
    decline(s, now: number) {
      if (s.offer) vacancy(s, now)
    },
    expire(s, now: number) {
      if (s.offer && now >= s.expires) vacancy(s, now)
    },
    rejoin(s, id: string) {
      s.queue = s.queue.filter((w) => w !== id).concat(id)
    },
  },
}).runs(({ cancel, accept, decline, expire, rejoin }) => {
  const originalLink = accept("A")
  return {
    Expiry: [[cancel(0), expire(5), originalLink, { occupant: "", offer: "B" }]],
    Accept: [
      [cancel(0), originalLink, expire(5), { occupant: "A", queue: ["B", "C"], expires: 0 }],
    ],
    Return: [
      [cancel(0), decline(1), rejoin("A"), decline(2), decline(3), { offer: "A", expires: 8 }],
      [originalLink, { occupant: "A" }],
    ],
  }
})
