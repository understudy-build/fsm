import { expect, it } from "vitest"

import { connect, type Dial } from "../examples/link.js"
import { room, type Message, type Receipt, type Wire } from "../examples/room.js"
import * as f from "../src/index.js"
import * as r from "../src/resources.js"
import { explore, simulate, virtualClock } from "../src/verify.js"

type Frame = { readonly type: string; readonly room?: string; readonly id?: string }

/** A server at the other end of each socket. Everything above the frames is real. */
function world() {
  const clock = virtualClock()
  const wires: ReturnType<typeof wire>[] = []
  function wire(on: Parameters<Dial>[0]) {
    const sent: Frame[] = []
    let closed = false
    return {
      sent,
      send: (data: string) => void sent.push(JSON.parse(data) as Frame),
      close() {
        closed = true
        on.close()
      },
      closed: () => closed,
      open: () => on.open(),
      say: (frame: object) => on.frame(JSON.stringify(frame)),
      babble: (data: string) => on.frame(data),
    }
  }
  const shared = connect({
    clock,
    dial(on) {
      const next = wire(on)
      wires.push(next)
      return next
    },
  })
  function member() {
    return f.actor(room, { clock, resources: { connection: shared.connection } })
  }
  return { clock, shared, member, wire: (index: number) => wires[index]!, wires }
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const message = (id: string): Message => ({ id, text: id + "!" })
type Member = ReturnType<ReturnType<typeof world>["member"]>
const heard = (app: Member) => {
  const now = app.get()
  return now.state === "joined" ? now.data.heard.map(({ id }) => id) : []
}
const posts = (app: Member) => {
  const now = app.get()
  return now.state === "joined" ? now.data.posts.map(({ id, status }) => `${id} ${status}`) : []
}

it("subscribes whichever comes first, the room or the connection", () => {
  const { member, wire } = world()
  const early = member()
  early.attempt("enter", "a")
  expect(wire(0).sent).toEqual([])
  wire(0).open()
  expect(wire(0).sent).toEqual([{ type: "join", room: "a" }])
  const late = member()
  late.attempt("enter", "b")
  expect(wire(0).sent).toEqual([
    { type: "join", room: "a" },
    { type: "join", room: "b" },
  ])
})

it("shares one connection between two members, and neither closes it", () => {
  const { member, wire, shared, wires, clock } = world()
  const [one, two] = [member(), member()]
  wire(0).open()
  for (const app of [one, two]) app.attempt("enter", "a")
  wire(0).say({ type: "message", room: "a", ...message("m1") })
  one.stop()
  wire(0).say({ type: "message", room: "a", ...message("m2") })
  expect([heard(one), heard(two)]).toEqual([["m1"], ["m1", "m2"]])
  expect(wire(0).sent.map(({ type }) => type)).toEqual(["join"])
  two.attempt("leave")
  expect(wire(0).sent.map(({ type }) => type)).toEqual(["join", "leave"])
  one.stop()
  shared.stop()
  clock.advance(5_000)
  expect(wires).toHaveLength(1)
})

it("joins again after a reconnect and hears nothing from the wire that dropped", () => {
  const { member, wire, clock } = world()
  const app = member()
  wire(0).open()
  app.attempt("enter", "a")
  wire(0).close()
  wire(0).say({ type: "message", room: "a", ...message("ghost") })
  clock.advance(1_000)
  wire(1).open()
  wire(0).say({ type: "message", room: "a", ...message("ghost") })
  wire(1).say({ type: "message", room: "a", ...message("m1") })
  expect(wire(1).sent).toEqual([{ type: "join", room: "a" }])
  expect(heard(app)).toEqual(["m1"])
})

it("settles each acknowledged write on its own, and a refusal stays typed", async () => {
  const { member, wire } = world()
  const app = member()
  wire(0).open()
  app.attempt("enter", "a")
  app.attempt("post", message("m1"))
  app.attempt("post", message("m2"))
  wire(0).say({ type: "refused", id: "m2" })
  wire(0).say({ type: "sent", id: "m1" })
  await tick()
  expect(posts(app)).toEqual(["m1 sent", "m2 refused"])
})

it("never repeats a write that was in flight, and ignores its late reply", async () => {
  const { member, wire, clock } = world()
  const app = member()
  wire(0).open()
  app.attempt("enter", "a")
  app.attempt("post", message("m1"))
  wire(0).close()
  expect(posts(app)).toEqual(["m1 unknown"])
  // Nothing was sent, so the user can safely repeat this one.
  app.attempt("post", message("m2"))
  expect(posts(app)).toEqual(["m1 unknown", "m2 unsent"])
  clock.advance(1_000)
  wire(1).open()
  wire(0).say({ type: "sent", id: "m1" })
  await tick()
  expect(posts(app)).toEqual(["m1 unknown", "m2 unsent"])
  expect(wire(1).sent.map(({ type }) => type)).toEqual(["join"])
})

it("drops a one-way signal while offline instead of sending it late", () => {
  const { member, wire } = world()
  const app = member()
  app.attempt("enter", "a")
  app.attempt("type")
  wire(0).open()
  expect(wire(0).sent.map(({ type }) => type)).toEqual(["join"])
  app.attempt("type")
  app.attempt("type")
  expect(wire(0).sent.map(({ type }) => type)).toEqual(["join", "typing", "typing"])
})

it("ignores a write that settles after the user left", async () => {
  const { member, wire } = world()
  const app = member()
  wire(0).open()
  app.attempt("enter", "a")
  app.attempt("post", message("m1"))
  app.attempt("leave")
  app.attempt("enter", "a")
  wire(0).say({ type: "sent", id: "m1" })
  await tick()
  expect(posts(app)).toEqual([])
})

it("sends a message again only when the user asks and the server cannot have it", async () => {
  const { member, wire, clock } = world()
  const app = member()
  app.attempt("enter", "a")
  app.attempt("post", message("m1"))
  expect(posts(app)).toEqual(["m1 unsent"])
  wire(0).open()
  expect(wire(0).sent.map(({ type }) => type)).toEqual(["join"])
  app.attempt("post", message("m1"))
  expect(posts(app)).toEqual(["m1 sending"])
  expect(app.attempt("post", message("m1"))).toMatchObject({ status: "refused" })
  wire(0).say({ type: "refused", id: "m1" })
  await tick()
  app.attempt("post", message("m1"))
  wire(0).close()
  expect(posts(app)).toEqual(["m1 unknown"])
  clock.advance(1_000)
  wire(1).open()
  expect(app.attempt("post", message("m1"))).toMatchObject({ status: "refused" })
  expect(wire(0).sent.filter(({ type }) => type === "post")).toHaveLength(2)
  expect(wire(1).sent.map(({ type }) => type)).toEqual(["join"])
})

it.each(["{", "null", '{"type":"sent"}', '{"type":"moved","id":"m1"}'])(
  "stops trusting a connection that says %s, which may have been an answer",
  async (data) => {
    const { member, wire, clock } = world()
    const app = member()
    wire(0).open()
    app.attempt("enter", "a")
    app.attempt("post", message("m1"))
    wire(0).babble(data)
    wire(0).say({ type: "sent", id: "m1" })
    await tick()
    expect(posts(app)).toEqual(["m1 unknown"])
    expect(wire(0).closed()).toBe(true)
    clock.advance(1_000)
    wire(1).open()
    expect(wire(1).sent).toEqual([{ type: "join", room: "a" }])
  },
)

it("cannot tell what became of a message when the wire itself fails", async () => {
  const connection = r.slot<Wire>({
    listen: () => () => {},
    typing: () => {},
    post: () => Promise.reject(new Error("Socket is closing")),
  })
  const app = f.actor(room, { resources: { connection } })
  app.attempt("enter", "a")
  app.attempt("post", message("m1"))
  await tick()
  expect(posts(app)).toEqual(["m1 unknown"])
})

/** A wire that forgets to unsubscribe and answers whenever the test says so. */
function careless() {
  const receivers: ((message: Message) => void)[] = []
  const answers: ((receipt: Receipt) => void)[] = []
  const wire: Wire = {
    listen(_, receive) {
      receivers.push(receive)
      return () => {}
    },
    typing: () => {},
    post: () => new Promise((resolve) => answers.push(resolve)),
  }
  return { wire, receivers, answers }
}

it("ignores callbacks that a borrowed connection keeps after it was replaced", () => {
  const { wire, receivers } = careless()
  const connection = r.slot(wire)
  const app = f.actor(room, { resources: { connection } })
  app.attempt("enter", "a")
  connection.attach(careless().wire)
  receivers[0]!(message("old"))
  expect(heard(app)).toEqual([])
})

it("treats the same wire attached again as another connection", async () => {
  const { wire, receivers, answers } = careless()
  const connection = r.slot(wire)
  const app = f.actor(room, { resources: { connection } })
  app.attempt("enter", "a")
  app.attempt("post", message("m1"))
  const revoke = connection.attach(wire)
  expect(posts(app)).toEqual(["m1 unknown"])
  receivers[0]!(message("old"))
  receivers[1]!(message("new"))
  answers[0]!({ id: "m1", status: "sent" })
  await tick()
  expect([heard(app), posts(app)]).toEqual([["new"], ["m1 unknown"]])
  revoke()
  app.attempt("post", message("m2"))
  expect(posts(app)).toEqual(["m1 unknown", "m2 unsent"])
})

it("takes back only its own connection", () => {
  const connection = r.slot<Wire>()
  const app = f.actor(room, { resources: { connection } })
  app.attempt("enter", "a")
  const [one, two] = [careless(), careless()]
  const revoke = connection.attach(one.wire)
  connection.attach(two.wire)
  revoke()
  two.receivers[0]!(message("m1"))
  expect(heard(app)).toEqual(["m1"])
})

it("borrows only while someone observes, and lets a moment pass that nobody saw", () => {
  const { shared, wire } = world()
  const app = f.actor(room, { run: "observed", resources: { connection: shared.connection } })
  const types = () => wire(0).sent.map(({ type }) => type)
  wire(0).open()
  app.attempt("enter", "a")
  app.attempt("type")
  expect(types()).toEqual([])
  const leave = app.subscribe(() => {})
  expect(types()).toEqual(["join"])
  app.attempt("type")
  leave()
  app.attempt("type")
  expect(types()).toEqual(["join", "typing", "leave"])
  app.subscribe(() => {})
  expect(types()).toEqual(["join", "typing", "leave", "join"])
})

it("never leaves a message on its way when nobody observes any more", async () => {
  const { shared, wire } = world()
  const app = f.actor(room, { run: "observed", resources: { connection: shared.connection } })
  wire(0).open()
  app.attempt("enter", "a")
  app.attempt("post", message("m1"))
  const leave = app.subscribe(() => {})
  app.attempt("post", message("m2"))
  leave()
  wire(0).say({ type: "sent", id: "m2" })
  await tick()
  app.subscribe(() => {})
  await tick()
  expect(posts(app)).not.toContain("m2 sending")
  expect(posts(app)).toEqual(["m1 unsent", "m2 sent"])
  expect(wire(0).sent.filter(({ type }) => type === "post")).toHaveLength(1)
})

it("describes the calls of a pure step without a connection", () => {
  const joined = room.next.enter("a")
  const step = joined.next.post(message("m1"))
  if (step.status !== "accepted") throw new Error("Not posted")
  expect(step.starts).toEqual([{ name: "write", input: { room: "a", ...message("m1") } }])
  expect(step.data.posts).toEqual([{ ...message("m1"), status: "sending" }])
  expect(JSON.parse(JSON.stringify(step))).toMatchObject({ state: "joined" })
})

it("simulates a drop before, during and after a write", () => {
  const run = simulate(room)
  run.send("enter", "a")
  expect(run.watch("feed").input).toBe("a")
  run.withdraw("connection")
  expect(run.streams).toEqual([])
  run.send("post", message("m1"))
  run.lend("connection")
  run.watch("feed").push(message("m0"))
  run.send("post", message("m2"))
  run.send("post", message("m3"))
  run.job("write").resolve({ id: "m3", status: "sent" })
  run.withdraw("connection")
  expect(run.get()).toMatchObject({
    data: {
      heard: [{ id: "m0" }],
      posts: [
        { id: "m1", status: "unsent" },
        { id: "m2", status: "unknown" },
        { id: "m3", status: "sent" },
      ],
    },
  })
  expect(simulate(room, run.trace).get()).toEqual(run.get())
})

it("finds a write that a drop leaves in doubt", () => {
  const found = explore(room, {
    events: [
      { type: "enter", data: "a" },
      { type: "post", data: message("m1") },
    ],
    tasks: {
      hint: [{ value: undefined }],
      write: [{ value: { id: "m1", status: "sent" } }, { value: { id: "m1", status: "refused" } }],
    },
    watch: { feed: [{ value: message("m0") }] },
    resources: ["connection"],
    depth: 3,
    invariants: {
      settled: (view) => {
        const now = view.get()
        return now.state !== "joined" || now.data.posts.every(({ status }) => status !== "unknown")
      },
    },
  })
  expect(found).toMatchObject({ status: "broken", invariant: "settled" })
  expect(found.status === "broken" && found.trace.map(({ kind }) => kind)).toEqual([
    "send",
    "send",
    "withdraw",
  ])
})
