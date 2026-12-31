import { expect, it } from "vitest"

import { room } from "../examples/room.js"
import { child } from "../src/compose.js"
import * as f from "../src/index.js"
import * as r from "../src/resources.js"
import { explore, simulate } from "../src/verify.js"

const message = (id: string) => ({ id, text: id + "!" })
/** Simulation lends stand-ins, so touching one means that it ran an effect. */
const never = (): void => {
  throw new Error("A simulation ran an effect")
}

type Bell = { readonly ring: (text: string) => void }
const bell = r.resource("connection", f.data<Bell>)
/** A hall with a room in it. Both name a connection, and each has its own. */
const hall = f.machine("open", {
  open: {
    inner: child(room),
    greet: f.stay((_, text: string) => f.start({ ring: text }, undefined)),
    ring: r.call(bell)(never, { input: f.data<string>, fail: "silent" }),
  },
  silent: {},
})

type Row = { readonly show: () => Promise<void> }
const row = r.resource("row", { key: f.data<string>, value: f.data<Row> })
const list = f.machine(
  { state: "on", data: [] },
  {
    on: f.on(f.data<readonly string[]>, {
      pick: f.stay((log, id: string) => f.start({ show: id }, log)),
      show: r.call(row)(never, {
        input: f.data<string>,
        at: (id) => id,
        key: (id) => id,
        done: f.stay((log) => [...log, "shown"]),
        fail: f.stay((log, { kind, input }) => [...log, `${input} ${kind}`]),
      }),
    }),
  },
)

it("gives a child a connection of its own", () => {
  const run = simulate(hall)
  const inner = () => run.children.inner!
  inner().send("enter", "a")
  inner().send("post", message("m1"))
  inner().withdraw("connection")
  expect(inner().streams).toEqual([])
  expect(inner().get()).toMatchObject({ data: { posts: [{ id: "m1", status: "unknown" }] } })
  run.send("greet", "hi")
  expect(run.job("ring").input).toBe("hi")
  inner().lend("connection")
  inner().watch("feed").push(message("m2"))
  expect(inner().get()).toMatchObject({ data: { heard: [{ id: "m2" }] } })
  const again = simulate(hall, run.trace)
  expect(again.children.inner!.get()).toEqual(inner().get())
  expect(again.job("ring").input).toBe("hi")
  run.withdraw("connection")
  expect(run.get().state).toBe("silent")
})

it("replaces a connection, which starts the feed again and never the write", () => {
  const run = simulate(room)
  run.send("enter", "a")
  run.send("post", message("m1"))
  const [feed, write] = [run.watch("feed"), run.job("write")]
  run.lend("connection")
  expect(run.pending).toEqual([])
  expect(run.streams).toHaveLength(1)
  expect(feed.signal.aborted && write.signal.aborted).toBe(true)
  expect(feed.push(message("old"))).toBe(false)
  expect(write.resolve({ id: "m1", status: "sent" })).toBe(false)
  expect(run.get()).toMatchObject({
    data: { heard: [], posts: [{ id: "m1", status: "unknown" }] },
  })
  expect(simulate(room, run.trace).get()).toEqual(run.get())
})

it("lets a moment pass while paused", () => {
  const run = simulate(room)
  run.send("enter", "a")
  run.pause()
  run.send("type")
  run.resume()
  expect(run.pending).toEqual([])
  expect(run.streams.map(({ name }) => name)).toEqual(["feed"])
  run.send("type")
  expect(run.pending.map(({ name }) => name)).toEqual(["hint"])
  const again = simulate(room, run.trace)
  expect(again.pending.map(({ name }) => name)).toEqual(["hint"])
})

it("learns while paused that a drop left a write in doubt", () => {
  const run = simulate(room)
  run.send("enter", "a")
  run.send("post", message("m1"))
  run.pause()
  run.withdraw("connection")
  run.send("post", message("m2"))
  run.lend("connection")
  run.resume()
  expect(run.pending).toEqual([])
  expect(run.get()).toMatchObject({
    data: {
      posts: [
        { id: "m1", status: "unknown" },
        { id: "m2", status: "unsent" },
      ],
    },
  })
  expect(simulate(room, run.trace).get()).toEqual(run.get())
})

it("takes back one key, or all but one", () => {
  const run = simulate(list)
  run.send("pick", "a")
  run.send("pick", "b")
  run.withdraw("row", "a")
  expect(run.pending.map(({ input }) => input)).toEqual(["b"])
  run.withdraw("row")
  run.lend("row", "c")
  run.send("pick", "a")
  run.send("pick", "c")
  expect(run.pending.map(({ input }) => input)).toEqual(["c"])
  run.lend("row")
  run.send("pick", "a")
  expect(run.pending.map(({ input }) => input)).toEqual(["a"])
  expect(run.get().data).toEqual(["a lost", "b lost", "a unavailable", "c lost"])
  expect(simulate(list, run.trace).get()).toEqual(run.get())
})

it("explores a drop inside a child, and can replay what it found", () => {
  const found = explore(hall, {
    events: [],
    tasks: { ring: [{ value: undefined }] },
    children: {
      inner: {
        events: [
          { type: "enter", data: "a" },
          { type: "post", data: message("m1") },
        ],
        tasks: { hint: [{ value: undefined }], write: [{ value: { id: "m1", status: "sent" } }] },
        watch: { feed: [{ value: message("m0") }] },
        resources: ["connection"],
      },
    },
    depth: 3,
    invariants: {
      settled: ({ children }) => {
        const now = children.inner?.get()
        return now?.state !== "joined" || now.data.posts.every(({ status }) => status !== "unknown")
      },
    },
  })
  if (found.status !== "broken") throw new Error(`The search ${found.status}`)
  expect(found.trace.at(-1)).toMatchObject({ kind: "child", command: { kind: "withdraw" } })
  expect(simulate(hall, found.trace).children.inner!.get()).toMatchObject({
    data: { posts: [{ id: "m1", status: "unknown" }] },
  })
})
