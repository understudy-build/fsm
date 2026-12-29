// @vitest-environment happy-dom
import { fireEvent, render } from "@testing-library/react"
import type { DetachedWindowAPI } from "happy-dom"
import { Component, StrictMode, useLayoutEffect, type ReactNode } from "react"
import { describe, expect, it, onTestFinished, vi } from "vitest"
import { z } from "zod"

import { store } from "../examples/socket-store.js"
import { socket } from "../examples/socket.js"
import { watch } from "../src/activities.js"
import { child } from "../src/compose.js"
import { machine, on, schema, stay, task } from "../src/index.js"
import * as persist from "../src/persist.js"
import { useMachine } from "../src/react.js"

function memory() {
  const data = new Map<string, string>()
  return {
    data,
    storage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    },
  }
}

it("hydrates, persists, switches keys, and forwards latest callbacks via persister.bind in Strict Mode", () => {
  const step = z.strictObject({ count: z.number().int().nonnegative() })
  const counter = machine(
    { state: "open", data: { count: 0 } },
    {
      open: on(schema(step), {
        inc: stay(({ count }) => ({ count: count + 1 })),
      }),
    },
  )
  const door = machine("locked", { locked: { unlock: "open" }, open: {} })
  const data = new Map<string, string>()
  const kv = persist.persister(
    {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => void data.set(key, value),
      removeItem: (key) => void data.delete(key),
    },
    persist.snapshot(counter),
  )
  const doorKv = persist.persister({ getItem: () => null, setItem() {} }, persist.snapshot(door))
  const labels: string[] = []
  function Counter({
    id,
    label,
    initial,
  }: {
    id: string
    label: string
    initial?: { state: "open"; data: { count: number } }
  }) {
    const view = useMachine(counter, {
      ...(initial ? { initial } : {}),
      persist: kv.bind(`counter:${id}`),
    })
    return (
      <>
        <output>{view.data.count}</output>
        <button
          onClick={() => {
            const step = view.send.inc()
            if (step.status === "accepted") labels.push(`${label}:${step.data.count}`)
          }}
        >
          Inc
        </button>
      </>
    )
  }
  function BadBinding() {
    // @ts-expect-error persister binding must match the machine's state union
    useMachine(counter, { persist: doorKv.bind("door:1") })
    return null
  }
  void BadBinding

  const first = render(
    <StrictMode>
      <Counter id="a" label="v1" />
    </StrictMode>,
  )
  expect(first.getByRole("status").textContent).toBe("0")
  fireEvent.click(first.getByRole("button", { name: "Inc" }))
  expect(first.getByRole("status").textContent).toBe("1")
  first.rerender(
    <StrictMode>
      <Counter id="a" label="v2" />
    </StrictMode>,
  )
  fireEvent.click(first.getByRole("button", { name: "Inc" }))
  expect(first.getByRole("status").textContent).toBe("2")
  expect(labels).toEqual(["v1:1", "v2:2"])

  // Switching the persist key starts a separate persisted session automatically.
  first.rerender(
    <StrictMode>
      <Counter id="b" label="v2" />
    </StrictMode>,
  )
  expect(first.getByRole("status").textContent).toBe("0")
  fireEvent.click(first.getByRole("button", { name: "Inc" }))
  expect(first.getByRole("status").textContent).toBe("1")
  first.unmount()

  // Remounting hydrates synchronously from storage and keeps explicit initial authoritative.
  const resumed = render(
    <StrictMode>
      <Counter id="a" label="v3" />
    </StrictMode>,
  )
  expect(resumed.getByRole("status").textContent).toBe("2")
  resumed.unmount()

  const overridden = render(
    <StrictMode>
      <Counter id="a" label="v4" initial={{ state: "open", data: { count: 10 } }} />
    </StrictMode>,
  )
  expect(overridden.getByRole("status").textContent).toBe("10")
  overridden.unmount()
})

it("persists and restores child trees and flushes asyncPersister.bind on unmount in Strict Mode", async () => {
  const treeData = new Map<string, string>()
  const treeKv = persist.persister(
    {
      getItem: (key) => treeData.get(key) ?? null,
      setItem: (key, value) => void treeData.set(key, value),
    },
    store,
  )
  function Channel({ id }: { id: string }) {
    const view = useMachine(socket, { persist: treeKv.bind(`sock:${id}`) })
    const { children } = view
    if (view.is("released"))
      return <output>{view.data.reader.bytes + view.data.writer.bytes}</output>
    return (
      <>
        {children.reader && (
          <button onClick={() => children.reader!.send.finish?.({ bytes: 3 })}>Reader</button>
        )}
        {children.writer && (
          <button onClick={() => children.writer!.send.finish?.({ bytes: 5 })}>Writer</button>
        )}
      </>
    )
  }

  const first = render(
    <StrictMode>
      <Channel id="1" />
    </StrictMode>,
  )
  fireEvent.click(first.getByRole("button", { name: "Reader" }))
  expect(first.queryByRole("button", { name: "Reader" })).toBeNull()
  first.unmount()

  const second = render(
    <StrictMode>
      <Channel id="1" />
    </StrictMode>,
  )
  expect(second.queryByRole("button", { name: "Reader" })).toBeNull()
  fireEvent.click(second.getByRole("button", { name: "Writer" }))
  expect(second.getByRole("status").textContent).toBe("8")
  second.unmount()

  // asyncPersister.bind flushes throttled writes on unmount.
  const notes = machine(
    { state: "edit", data: { text: "" } },
    {
      edit: on(schema(z.strictObject({ text: z.string() })), {
        type: stay((_, { text }: { text: string }) => ({ text })),
      }),
    },
  )
  const writes: string[] = []
  const asyncData = new Map<string, string>()
  const asyncKv = persist.asyncPersister(
    {
      async getItem(key) {
        return asyncData.get(key) ?? null
      },
      async setItem(key, value) {
        writes.push(value)
        asyncData.set(key, value)
      },
    },
    persist.snapshot(notes),
    { throttleMs: 1_000 },
  )
  function Editor({ initial }: { initial?: { state: "edit"; data: { text: string } } }) {
    const view = useMachine(notes, { initial, persist: asyncKv.bind("note:1") })
    return (
      <>
        <button onClick={() => view.send.type({ text: "A" })}>A</button>
        <button onClick={() => view.send.type({ text: "B" })}>B</button>
      </>
    )
  }
  const editorView = render(<Editor initial={{ state: "edit", data: { text: "init" } }} />)
  fireEvent.click(editorView.getByRole("button", { name: "A" }))
  fireEvent.click(editorView.getByRole("button", { name: "B" }))
  editorView.unmount()
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(await asyncKv.load("note:1")).toEqual({
    status: "ok",
    value: { state: "edit", data: { text: "B" } },
  })
  expect(writes).toHaveLength(2)
})

describe("a component bound to an entry that it cannot read", () => {
  const count = machine(
    { state: "n", data: 0 },
    { n: on(schema(z.number()), { inc: stay((n) => n + 1) }) },
  )
  const newer = JSON.stringify({ version: 2, value: { state: "n", data: 7 } })
  function setup({ entry = newer }: { entry?: string } = {}) {
    const { data, storage } = memory()
    data.set("n", entry)
    const errors: persist.PersistFailure[] = []
    const disk = { ...storage, removeItem: (key: string) => void data.delete(key) }
    const stored = persist.persister(disk, persist.snapshot(count), {
      onError: (error) => errors.push(error),
    })
    function Count() {
      const view = useMachine(count, { persist: stored.bind("n") })
      return <button onClick={() => view.send.inc()}>{view.data}</button>
    }
    const screen = render(<Count />)
    onTestFinished(screen.unmount)
    const inc = () => fireEvent.click(screen.getByRole("button"))
    return { data, disk, errors, stored, inc, shown: () => screen.getByRole("button").textContent }
  }
  const wrongVersion = { status: "wrongVersion", expected: 1, found: 2 }

  it("starts fresh, leaves the entry alone and reports every state that it does not save", () => {
    const { data, errors, inc, shown } = setup()
    const unreadable = { status: "unreadable", key: "n", loaded: wrongVersion }
    expect(errors).toEqual([unreadable])
    inc()
    expect(shown()).toBe("1")
    expect(errors).toEqual([unreadable, unreadable])
    expect(data.get("n")).toBe(newer)
  })

  it("saves again once the entry is removed", () => {
    const { data, errors, stored, inc } = setup()
    expect(stored.remove("n")).toEqual({ status: "ok" })
    inc()
    expect(data.get("n")).toBe(JSON.stringify({ version: 1, value: { state: "n", data: 1 } }))
    expect(errors).toHaveLength(1)
  })

  it("keeps an entry that becomes readable after the component started without it", () => {
    const { data, errors, inc } = setup()
    const good = JSON.stringify({ version: 1, value: { state: "n", data: 7 } })
    data.set("n", good)
    inc()
    expect(data.get("n")).toBe(good)
    expect(errors).toHaveLength(2)
  })
})

it("a persisted component stores what its work commits on mount", () => {
  const map = new Map<string, string>()
  const count = machine(
    { state: "n", data: 0 },
    {
      n: on(schema(z.number()), {
        read: watch<number>()({ each: stay((_, n) => n), key: () => 0 }),
      }),
    },
  )
  const stored = persist.persister(
    { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value) },
    persist.snapshot(count),
  )
  function Count() {
    const view = useMachine(count, {
      persist: stored.bind("n"),
      watch: { read: (_, { push }) => push(5) },
    })
    return <output>{view.data}</output>
  }
  const screen = render(<Count />)
  expect(screen.getByRole("status").textContent).toBe("5")
  expect(stored.load("n")).toEqual({ status: "ok", value: { state: "n", data: 5 } })
  screen.unmount()
})

it.each(["sync", "async"])(
  "the %s binding stores a send made from a layout effect",
  async (kind) => {
    const door = machine("shut", { shut: { open: "opened" }, opened: { close: "shut" } })
    const { data, storage } = memory()
    const codec = persist.snapshot(door)
    const stored =
      kind === "sync" ? persist.persister(storage, codec) : persist.asyncPersister(storage, codec)
    function Door({ open }: { open: boolean }) {
      const { state, send } = useMachine(door, { persist: stored.bind("door") })
      useLayoutEffect(() => {
        if (open) send.open?.()
      }, [])
      return <output>{state}</output>
    }
    const untouched = render(<Door open={false} />)
    untouched.unmount()
    expect(data.size).toBe(0)
    const screen = render(<Door open />)
    expect(screen.getByRole("status").textContent).toBe("opened")
    expect(await stored.load("door")).toEqual({ status: "ok", value: { state: "opened" } })
    screen.unmount()
  },
)

it("a tree binding stores a send that a layout effect made before the children started", () => {
  const side = machine("open", { open: { finish: "closed" }, closed: {} })
  const panel = machine("shut", { shut: { open: "opened" }, opened: { side: child(side) } })
  const { storage } = memory()
  const stored = persist.persister(storage, persist.tree(panel))
  function Panel() {
    const { state, send } = useMachine(panel, { persist: stored.bind("panel") })
    useLayoutEffect(() => void send.open?.(), [])
    return <output>{state}</output>
  }
  render(<Panel />).unmount()
  expect(stored.load("panel")).toMatchObject({
    status: "ok",
    value: { state: "opened", children: { side: { state: "open" } } },
  })
})

it("a reload continues the work that the first state started, before any event", () => {
  const job = machine("sending", {
    sending: { send: task({ done: "sent", fail: "sent" }), cancel: "sent" },
    sent: {},
  })
  const { storage } = memory()
  const stored = persist.persister(storage, persist.tree(job))
  const runs: string[] = []
  function Job() {
    const { state } = useMachine(job, {
      persist: stored.bind("job"),
      tasks: {
        send(_, { runId }) {
          runs.push(runId)
          return new Promise<void>(() => {})
        },
      },
    })
    return <output>{state}</output>
  }
  render(<Job />).unmount()
  render(<Job />).unmount()
  expect(runs).toHaveLength(2)
  expect(runs[1]).toBe(runs[0])
})

it("detaches the persister of a component whose machine fails to start", () => {
  const done = machine("done", { done: {} })
  const loop = machine("a", {
    a: { next: child(done, { done: { done: "b" } }) },
    b: { back: child(done, { done: { done: "a" } }) },
  })
  let attached = 0
  class Boundary extends Component<{ children: ReactNode }> {
    override state = { failed: false }
    static getDerivedStateFromError = () => ({ failed: true })
    override render = () => (this.state.failed ? <p role="alert">Failed</p> : this.props.children)
  }
  function Loop() {
    useMachine(loop, {
      persist: {
        key: "loop",
        attach() {
          attached++
          return () => attached--
        },
      },
    })
    return null
  }
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  onTestFinished(() => errors.mockRestore())
  // Report a throwing listener on the window as a browser does. React 18 relies on it in
  // development. Vitest turns it off in happy-dom with a deprecated setting, and no other turns it
  // on again.
  const { happyDOM } = window as unknown as Window & { happyDOM?: DetachedWindowAPI }
  if (happyDOM) {
    // oxlint-disable-next-line typescript/no-deprecated
    happyDOM.settings.disableErrorCapturing = false
    // oxlint-disable-next-line typescript/no-deprecated
    onTestFinished(() => void (happyDOM.settings.disableErrorCapturing = true))
  }
  const screen = render(
    <Boundary>
      <Loop />
    </Boundary>,
  )
  expect(screen.getByRole("alert")).toBeDefined()
  expect(attached).toBe(0)
  screen.unmount()
})

it("a component that starts elsewhere saves through a binding that met an unreadable entry", () => {
  const door = machine("shut", { shut: { open: "opened" }, opened: { close: "shut" } })
  const { data, storage } = memory()
  data.set("door", "from another app")
  const stored = persist.persister(storage, persist.snapshot(door), { onError() {} })
  const binding = stored.bind("door")
  function Door({ fresh }: { fresh?: boolean }) {
    const { state, send } = useMachine(door, {
      persist: binding,
      ...(fresh && { initial: "shut" as const }),
    })
    return <button onClick={() => send.open?.()}>{state}</button>
  }
  const first = render(<Door />)
  fireEvent.click(first.getByRole("button"))
  expect(data.get("door")).toBe("from another app")
  first.unmount()

  const second = render(<Door fresh />)
  fireEvent.click(second.getByRole("button", { name: "shut" }))
  expect(stored.load("door")).toEqual({ status: "ok", value: { state: "opened" } })
  second.unmount()
})
