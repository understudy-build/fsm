import { expect, test } from "vitest"

import * as compose from "../src/compose.js"
import * as f from "../src/index.js"
const m = f.machine("idle", {
  idle: { go: "loading" },
  loading: f.on(f.data<string>, {
    stop: "idle",
    lookup: f.task({ done: "ready", fail: "failed" }),
  }),
  ready: f.data<string>,
  failed: {},
})
const tick = () => new Promise((r) => setTimeout(r, 5))
test("routed failure reaches onError once, unless cancelled", async () => {
  const seen: unknown[] = []
  const boom = new Error("boom")
  const app = f.actor(m, {
    tasks: {
      lookup: async (_, { signal }) => {
        await tick()
        signal.throwIfAborted()
        throw boom
      },
    },
    onError: (c) => {
      seen.push([c, app.get().state])
    },
  })
  await app.view.send.go?.("x").tasks.lookup
  expect(app.get()).toEqual({ state: "failed" })
  expect(seen).toEqual([[boom, "loading"]])
  const b = f.actor(m, {
    tasks: {
      lookup: async (_, { signal }) => {
        await tick()
        signal.throwIfAborted()
        throw boom
      },
    },
    onError: (c) => {
      seen.push(c)
    },
  })
  b.view.send.go?.("x")
  b.view.send.stop?.()
  await tick()
  await tick()
  expect(seen).toHaveLength(1)
})
test("no onError: silent, and a parent hears its child", async () => {
  const quiet = f.actor(m, {
    tasks: {
      lookup: async () => {
        throw new Error("q")
      },
    },
  })
  expect(await quiet.view.send.go?.("x").tasks.lookup).toMatchObject({ status: "failed" })
  const child = f.machine("run", { run: { job: f.task({ done: "end", fail: "end" }) }, end: {} })
  const parent = f.machine("on", {
    on: { kid: compose.child(child, { done: { end: "off" } }) },
    off: {},
  })
  const seen: unknown[] = []
  f.actor(parent, {
    children: {
      kid: {
        tasks: {
          job: async () => {
            throw new Error("kid")
          },
        },
      },
    },
    onError: (c) => {
      seen.push(c)
    },
  })
  await tick()
  expect(seen).toMatchObject([{ message: "kid" }])
  const p2 = f.actor(parent, {
    children: {
      kid: {
        tasks: {
          job: async () => {
            throw new Error("kid")
          },
        },
      },
    },
  })
  await tick()
  expect(p2.get().state).toBe("off")
})
test("two edits captured from one view both land with stay", () => {
  for (const [edit, status] of [
    [f.stay(), "accepted"],
    [f.to("draft"), "stale"],
  ] as const) {
    const doc = f.machine(
      { state: "draft", data: { title: "" } },
      { draft: f.on(f.data<{ title: string }>, { edit }) },
    )
    const { send } = f.actor(doc).view
    send.edit({ title: "a" })
    expect(send.edit({ title: "ab" }).status).toBe(status)
  }
})
test("a bare name cannot name its own state", () => {
  const draft = f.data<{ title: string }>
  f.machine(
    { state: "draft", data: { title: "" } },
    {
      // @ts-expect-error say f.stay() or f.to("draft")
      draft: f.on(draft, {
        edit: "draft",
        save: f.task({ input: "title", done: "saved", fail: "saved" }),
      }),
      saved: {},
    },
  )
  f.machine(
    { state: "draft", data: { title: "" } },
    {
      // @ts-expect-error also as the last branch of a list
      draft: f.on(draft, { edit: [f.to("saved", () => f.skip), "draft"] }),
      saved: {},
    },
  )
  // A shared handler still names a member for every member.
  const app = f.actor(
    f.machine("a", { open: compose.group({ a: { next: "b" }, b: {} }, { reset: "a" }) }),
  )
  expect(app.view.send.reset().status).toBe("accepted")
})
