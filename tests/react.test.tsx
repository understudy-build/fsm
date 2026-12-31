import { act, fireEvent, render, waitFor } from "@testing-library/react"
import { Activity, StrictMode, useEffect, useLayoutEffect, useState } from "react"
import { renderToString } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { editor, openEditor } from "../examples/editor.js"
import { paymentMachine } from "../examples/payment.js"
import { player } from "../examples/player.js"
import { dashboard } from "../examples/scoreboards.js"
import { store } from "../examples/socket-store.js"
import { socket } from "../examples/socket.js"
import { watch } from "../src/activities.js"
// @vitest-environment happy-dom
import { child, group } from "../src/compose.js"
import { actor, after, on, data, task, run, to, machine, stay, type ViewOf } from "../src/index.js"
import * as f from "../src/index.js"
import { useActor, useMachine } from "../src/react.js"
import { virtualClock } from "../src/verify.js"
import { emit, match as matchOutput } from "../src/workflow.js"
import { makeLamp } from "./lamp.js"
import { record } from "./record.js"

it("updates an inline selection when only its props change, without restarting work", () => {
  const { lamp, signals } = makeLamp()
  function Label({ prefix }: { prefix: string }) {
    const value = useActor(lamp, (state) => ({ text: prefix + state.state }))
    return <button onClick={() => lamp.attempt("toggle")}>{value.text}</button>
  }
  const screen = render(<Label prefix="A " />)
  expect(screen.getByRole("button", { name: "A off" })).toBeDefined()
  screen.rerender(<Label prefix="B " />)
  const button = screen.getByRole("button", { name: "B off" })
  expect(signals).toHaveLength(1)
  expect(signals[0]?.aborted).toBe(false)
  fireEvent.click(button)
  expect(screen.getByRole("button", { name: "B on" })).toBeDefined()
  screen.unmount()
})

it("caches an allocating selector for repeated reads of the same snapshot", () => {
  const { lamp } = makeLamp()
  const projections: string[] = []
  function select(state: ReturnType<typeof lamp.get>) {
    projections.push(state.state)
    return { text: state.state }
  }
  function Label() {
    const value = useActor(lamp, select)
    return <button onClick={() => lamp.attempt("toggle")}>{value.text}</button>
  }
  const screen = render(<Label />)
  screen.rerender(<Label />)
  expect(projections).toEqual(["off"])
  fireEvent.click(screen.getByRole("button", { name: "off" }))
  expect(projections).toEqual(["off", "on"])
  screen.unmount()
})

it("routes a state named otherwise and other omitted states through the fallback", () => {
  const door = machine("closed", {
    closed: { open: "otherwise" },
    otherwise: { close: "locked" },
    locked: {},
  })
  function Door() {
    const view = useMachine(door)
    const result = view.match({ closed: () => undefined, otherwise: () => "other" })
    if (view.is("closed") && result !== undefined) throw new Error("fallback ran after a handler")
    return view.match({
      closed: ({ send }) => <button onClick={() => send.open()}>Open</button>,
      otherwise: (rest) =>
        rest.is("otherwise") ? (
          <button onClick={() => rest.send.close()}>Close</button>
        ) : (
          <output>{rest.state}</output>
        ),
    })
  }
  const screen = render(<Door />)
  fireEvent.click(screen.getByRole("button", { name: "Open" }))
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(screen.getByRole("status").textContent).toBe("locked")
  screen.unmount()
})

it("keeps a single initial request through Strict Mode replay and revokes it on deletion", () => {
  const model = machine("loading", {
    loading: { load: task({ done: "ready", fail: "failed" }), cancel: "failed" },
    ready: {},
    failed: {},
  })
  const calls: AbortSignal[] = []
  let cancel: (() => { status: string }) | undefined
  function Pane() {
    const view = useMachine(model, {
      tasks: {
        load(_, { signal }) {
          calls.push(signal)
          return new Promise<void>(() => {})
        },
      },
    })
    return (
      <button
        onClick={() => {
          cancel = view.send.cancel
        }}
      >
        {view.state}
      </button>
    )
  }
  const root = (
    <StrictMode>
      <Pane />
    </StrictMode>
  )
  expect(renderToString(root)).toContain("loading")
  expect(calls).toHaveLength(0)
  const screen = render(root)
  fireEvent.click(screen.getByRole("button", { name: "loading" }))
  expect(calls.map((signal) => signal.aborted)).toEqual([false])
  screen.unmount()
  expect(calls[0]?.aborted).toBe(true)
  expect(cancel?.().status).toBe("stale")
})

// React 19.2 added Activity. pnpm test:peers also runs these files on React 18.
it.skipIf(!Activity)(
  "stops work while Activity is hidden and starts a fresh timer when shown",
  async () => {
    const clock = virtualClock()
    const page = machine("waiting", { waiting: { delay: after(10, "done") }, done: {} })
    function Pane() {
      const view = useMachine(page, { clock })
      return <output>{view.state}</output>
    }
    const display = (mode: "visible" | "hidden") => (
      <StrictMode>
        <Activity mode={mode}>
          <Pane />
        </Activity>
      </StrictMode>
    )
    const screen = render(display("visible"))
    try {
      expect(clock.pending).toBe(1)
      await act(async () => screen.rerender(display("hidden")))
      expect(clock.pending).toBe(0)
      clock.advance(15)
      await act(async () => screen.rerender(display("visible")))
      expect(screen.getByRole("status").textContent).toBe("waiting")
      expect(clock.next).toBe(25)
      act(() => clock.advance(10))
      expect(screen.getByRole("status").textContent).toBe("done")
    } finally {
      screen.unmount()
    }
  },
)

it("lets cleanup update a parent on key changes and unmount without running in insertion effects", () => {
  const page = machine("open", { open: { track: watch({}) } })
  function Pane({ id, close }: { id: number; close: () => void }) {
    useMachine(page, { key: id, watch: { track: () => close } })
    return <p>Page {id}</p>
  }
  function Screen() {
    const [closed, count] = useState(0)
    const [id, show] = useState(1)
    return (
      <>
        <button onClick={() => show((n) => n + 1)}>Next</button>
        <button onClick={() => show(0)}>Hide</button>
        {id > 0 && <Pane id={id} close={() => count((n) => n + 1)} />}
        <output>{closed} closed</output>
      </>
    )
  }
  const errors = vi.spyOn(console, "error")
  const screen = render(
    <StrictMode>
      <Screen />
    </StrictMode>,
  )
  try {
    expect(screen.getByRole("status").textContent).toBe("0 closed")
    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    expect(screen.getByRole("status").textContent).toBe("1 closed")
    fireEvent.click(screen.getByRole("button", { name: "Hide" }))
    expect(screen.getByRole("status").textContent).toBe("2 closed")
    expect(errors.mock.calls.flat().join(" ")).not.toContain("useInsertionEffect")
  } finally {
    errors.mockRestore()
    screen.unmount()
  }
})

it("shares work across readers in Strict Mode and releases it after the last unmount", () => {
  const { lamp, active } = makeLamp()
  function Switch() {
    const { state, send } = useActor(lamp)
    const { toggle } = send
    return <button onClick={() => toggle()}>{state}</button>
  }
  function Label() {
    const { text } = useActor(lamp, (state) => ({ text: state.state.toUpperCase() }))
    return <output>{text}</output>
  }

  expect(renderToString(<Label />)).toContain("OFF")
  expect(active()).toBe(0)
  const controls = render(
    <StrictMode>
      <Switch />
    </StrictMode>,
  )
  const label = render(<Label />)
  fireEvent.click(controls.getByRole("button", { name: "off" }))
  expect(controls.getByRole("button", { name: "on" })).toBeDefined()
  expect(label.getByRole("status").textContent).toBe("ON")
  controls.unmount()
  expect(active()).toBe(1)
  label.unmount()
  expect(active()).toBe(0)
})

it("delivers a payment result to the latest owner callback without repeating the charge", async () => {
  const effects: string[] = []
  const bank = Promise.withResolvers<"paid" | "challenged">()
  function Checkout({ name }: { name: string }) {
    const { state, send } = useMachine(paymentMachine, {
      tasks: {
        pay(invoice) {
          effects.push("pay " + invoice)
          return bank.promise
        },
        async confirm(invoice) {
          effects.push(name + " confirm " + invoice)
          return { type: "redirect", url: "/receipt" } as const
        },
      },
      onOutput: (item) =>
        matchOutput(item, {
          by: "type",
          match: {
            redirect: ({ url }) => effects.push(name + " " + url),
            payFailed: ({ error }) => effects.push(String(error)),
          },
        }),
    })
    return <button onClick={() => send.pay?.({ invoice: "42" })}>{state}</button>
  }
  const screen = render(<Checkout name="A" />)
  fireEvent.click(screen.getByRole("button", { name: "idle" }))
  screen.rerender(<Checkout name="B" />)
  expect(screen.getByRole("button", { name: "paying" })).toBeDefined()
  await act(async () => bank.resolve("challenged"))
  expect(screen.getByRole("button", { name: "redirecting" })).toBeDefined()
  expect(effects).toEqual(["pay 42", "B confirm 42", "B /receipt"])
  screen.unmount()
})

it("renders an initial task without running it on the server and revokes its send on close", () => {
  const calls: AbortSignal[] = []
  let cancel: (() => { readonly status: string }) | undefined
  function Checkout() {
    const { state, send } = useMachine(paymentMachine, {
      initial: { state: "paying", data: { invoice: "42" } },
      tasks: {
        pay(_, { signal }) {
          calls.push(signal)
          return new Promise<never>(() => {})
        },
        confirm: async () => ({ type: "paid" }) as const,
      },
      onOutput() {},
    })
    return (
      <button
        onClick={() => {
          cancel = send.cancel
        }}
      >
        {state}
      </button>
    )
  }
  expect(renderToString(<Checkout />)).toContain("paying")
  expect(calls).toHaveLength(0)
  const screen = render(<Checkout />)
  fireEvent.click(screen.getByRole("button", { name: "paying" }))
  expect(calls).toHaveLength(1)
  screen.unmount()
  expect(calls[0]!.aborted).toBe(true)
  expect(cancel?.().status).toBe("stale")
})

it("hydrates the server's markup, then starts the initial task once", async () => {
  const starts: string[] = []
  const report = machine("loading", {
    loading: { load: task(data<string>, { done: to("ready", (_, text) => text), fail: "failed" }) },
    ready: on(data<string>, { reload: "loading" }),
    failed: {},
  })
  const reply = Promise.withResolvers<string>()
  function Report() {
    const view = useMachine(report, {
      tasks: {
        load() {
          starts.push("load")
          return reply.promise
        },
      },
    })
    return <output>{view.state === "ready" ? view.data : view.state}</output>
  }
  const page = (
    <StrictMode>
      <Report />
    </StrictMode>
  )
  const container = document.createElement("div")
  container.innerHTML = renderToString(page)
  const markup = container.querySelector("output")
  expect(markup?.textContent).toBe("loading")
  expect(starts).toEqual([])

  const mismatches: unknown[] = []
  const screen = render(page, {
    container,
    hydrate: true,
    onRecoverableError: (error) => mismatches.push(error),
  })
  expect(container.querySelector("output")).toBe(markup)
  expect(starts).toEqual(["load"])
  await act(async () => reply.resolve("12 sales"))
  expect(markup?.textContent).toBe("12 sales")
  expect(mismatches).toEqual([])
  screen.unmount()
})

it("reports a changed machine key requirement when a later render removes a task", async () => {
  const load = machine("idle", {
    idle: { start: "busy" },
    busy: {
      fetch: task({
        done: "idle",
        fail: to("failed", (_, cause) => ({ message: String(cause) })),
      }),
    },
    failed: data<{ message: string }>,
  })
  function Screen({ enabled }: { enabled: boolean }) {
    const tasks = { fetch: async () => {} }
    // Simulate an untyped consumer changing the worker layout under the same key.
    if (!enabled) Reflect.deleteProperty(tasks, "fetch")
    const view = useMachine(load, { tasks })
    if (view.is("failed")) return <output>{view.data.message}</output>
    return <button onClick={() => view.send.start?.()}>Start</button>
  }
  const screen = render(<Screen enabled />)
  screen.rerender(<Screen enabled={false} />)
  fireEvent.click(screen.getByRole("button", { name: "Start" }))
  expect((await screen.findByRole("status")).textContent).toContain("requires a new machine key")
  screen.unmount()
})

it("releases game subscriptions on unmount even if the last render omitted their handlers", () => {
  const feeds: AbortSignal[] = []
  function Scores({ live }: { live: boolean }) {
    const watchHandlers: Partial<
      Record<"scores", (_: string, ch: { signal: AbortSignal }) => void>
    > = {
      scores(_, { signal }) {
        feeds.push(signal)
      },
    }
    if (!live) Reflect.deleteProperty(watchHandlers, "scores")
    const { data } = useMachine(dashboard, { watch: watchHandlers as never })
    return <output>{data.games.join(", ")}</output>
  }
  const screen = render(<Scores live />)
  expect(feeds.map((feed) => feed.aborted)).toEqual([false, false])
  screen.rerender(<Scores live={false} />)
  screen.unmount()
  expect(feeds.map((feed) => feed.aborted)).toEqual([true, true])
})

it("a parent keeps its child's save running across unmounts and cancels it on close", () => {
  const clock = virtualClock()
  const writes: AbortSignal[] = []
  const screen = openEditor((_, { signal }) => {
    writes.push(signal)
    return new Promise<void>(() => {})
  }, clock)
  const app = screen.children.draft!
  function Editor() {
    const { state, send } = useActor(app)
    return <button onClick={() => send.edit({ draft: "A" })}>{state}</button>
  }
  const view = render(<Editor />)
  fireEvent.click(view.getByRole("button", { name: "idle" }))
  expect(view.getByRole("button", { name: "editing" })).toBeDefined()
  view.unmount()
  clock.advance(1500)
  expect(writes[0]?.aborted).toBe(false)
  const next = render(<Editor />)
  expect(next.getByRole("button", { name: "saving" })).toBeDefined()
  next.unmount()
  screen.attempt("close")
  expect(writes[0]?.aborted).toBe(true)
  screen.stop()
})

it("exposes a keyed view per game and revokes the old buttons on removal", () => {
  const match = machine("off", { off: { play: "live" }, live: { pause: "off" } })
  const boardModel = machine(
    { state: "live", data: { games: ["A", "B"] as readonly string[] } },
    {
      live: on(data<{ games: readonly string[] }>, {
        show: stay((_, { games }: { games: string[] }) => ({ games: [...games] })),
        games: child(match).each("games"),
      }),
    },
  )
  let pause: (() => { status: string }) | undefined
  function Board() {
    const { data, send, children } = useMachine(boardModel)
    return (
      <>
        <button
          onClick={() => {
            const remove = data.games.length === 2
            if (remove) pause = children.games?.get("A")?.send.pause
            send.show({ games: remove ? ["B"] : ["B", "A"] })
          }}
        >
          Toggle A
        </button>
        {data.games.map((id) => {
          const game = children.games?.get(id)
          if (!game) return null
          const toggle = game.send.play ?? game.send.pause
          return (
            <button key={id} onClick={() => toggle()}>
              {id} {game.state}
            </button>
          )
        })}
      </>
    )
  }
  const view = render(
    <StrictMode>
      <Board />
    </StrictMode>,
  )
  const click = (name: string) => fireEvent.click(view.getByRole("button", { name }))
  click("B off")
  click("A off")
  click("Toggle A")
  expect(view.queryByRole("button", { name: "A live" })).toBeNull()
  click("Toggle A")
  expect(view.getByRole("button", { name: "B live" })).toBeDefined()
  expect(pause?.().status).toBe("stale")
  expect(view.getByRole("button", { name: "A off" })).toBeDefined()
  view.unmount()
})

it("removes a finished child even when its parent stays in the same visit", () => {
  const dialog = machine("asking", { asking: { approve: "approved" }, approved: {} })
  const form = machine("open", {
    open: { dialog: child(dialog, { done: { approved: stay(() => {}) } }) },
  })
  function Review() {
    const { children } = useMachine(form)
    const approve = children.dialog?.send.approve
    return approve ? <button onClick={() => approve()}>Approve</button> : <output>Closed</output>
  }
  const view = render(<Review />)
  fireEvent.click(view.getByRole("button", { name: "Approve" }))
  expect(view.getByRole("status").textContent).toBe("Closed")
  view.unmount()
})

it("keeps named children cold on the server and uses the latest save callback after a rerender", () => {
  const clock = virtualClock()
  const writes: string[] = []
  function Document({ prefix }: { prefix: string }) {
    const { children } = useMachine(editor, {
      clock,
      children: {
        draft: {
          tasks: {
            async save(current) {
              writes.push(prefix + current)
            },
          },
        },
      },
    })
    const draft = children.draft
    return draft ? (
      <button onClick={() => draft.send.edit({ draft: "A" })}>{draft.state}</button>
    ) : (
      <output>Waiting</output>
    )
  }
  expect(renderToString(<Document prefix="server" />)).toContain("Waiting")
  const view = render(<Document prefix="old" />)
  fireEvent.click(view.getByRole("button", { name: "idle" }))
  clock.advance(1000)
  view.rerender(<Document prefix="new" />)
  act(() => {
    clock.advance(500)
  })
  expect(writes).toEqual(["newA"])
  view.unmount()
})

it("rejects colliding child names statically in the machine table", () => {
  const light = machine("off", { off: { switchOn: "on" }, on: {} })
  const other = machine("a", { a: {} })
  expect(() =>
    machine("writing", {
      // @ts-expect-error conflicting child declarations under the same name
      writing: { lamp: child(light), next: "preview" },
      // @ts-expect-error conflicting child declarations under the same name
      preview: { lamp: child(other) },
    }),
  ).toThrow("Conflicting child lamp")
})

it("uses the latest committed task and output handlers of a declared child", async () => {
  const calls: string[] = []
  const request = Promise.withResolvers<void>()
  const job = machine("ready", {
    ready: { start: "busy" },
    busy: {
      load: task({ done: to("done", () => emit(undefined, { type: "notify" })), fail: "ready" }),
    },
    done: {},
  })
  const panel = machine("closed", { closed: { open: "open" }, open: { job: child(job) } })
  function Panel({ id }: { id: string }) {
    const { send, children } = useMachine(panel, {
      children: {
        job: {
          tasks: {
            load: () => {
              calls.push("load " + id)
              return request.promise
            },
          },
          onOutput: () => calls.push("notify " + id),
        },
      },
    })
    const active = children.job
    return send.open ? (
      <button onClick={() => send.open?.()}>Open</button>
    ) : (
      <button onClick={() => active?.send.start?.()}>{active?.state}</button>
    )
  }
  const screen = (id: string) => (
    <StrictMode>
      <Panel id={id} />
    </StrictMode>
  )
  const view = render(screen("first"))
  view.rerender(screen("second"))
  fireEvent.click(view.getByRole("button", { name: "Open" }))
  fireEvent.click(view.getByRole("button", { name: "ready" }))
  expect(view.getByRole("button", { name: "busy" })).toBeDefined()
  view.rerender(screen("third"))
  await act(async () => request.resolve())
  expect(view.getByRole("button", { name: "done" })).toBeDefined()
  expect(calls).toEqual(["load second", "notify third"])
  view.unmount()
})

it("retains a restored join through the Strict Mode subscription probe", async () => {
  const app = actor(socket)
  app.children.reader!.attempt("finish", { bytes: 3 })
  const saved = await store.save(app)
  if (saved.status !== "ok") throw Error(saved.status)
  app.stop()
  const restored = await store.restore(saved.value)
  if (restored.status !== "ok") throw Error(restored.status)
  const restore = restored.value
  function Channel() {
    const view = useMachine(socket, { restore })
    const finish = view.children.writer?.send.finish
    if (view.is("released"))
      return <output>{view.data.reader.bytes + view.data.writer.bytes}</output>
    return <button onClick={() => finish?.({ bytes: 5 })}>Finish</button>
  }
  const view = render(
    <StrictMode>
      <Channel />
    </StrictMode>,
  )
  fireEvent.click(view.getByRole("button", { name: "Finish" }))
  expect(view.getByRole("status").textContent).toBe("8")
  view.unmount()
})

it("delivers an immediately completed group child once in Strict Mode", () => {
  const probe = machine("ready", { ready: {} })
  const pages = group(
    { opening: {}, shown: {} },
    { probe: child(probe, { done: { ready: "shown" } }) },
  )
  const steps: string[] = []
  const panel = record(machine("opening", { pages }), ({ event }) => steps.push(event.type))
  function Panel() {
    const { state } = useMachine(panel)
    return <output>{state}</output>
  }
  const view = render(
    <StrictMode>
      <Panel />
    </StrictMode>,
  )
  expect(view.getByRole("status").textContent).toBe("shown")
  expect(steps).toEqual(["probe.done.ready"])
  view.unmount()
})

it("matches the current visit and keeps captured send stale after re-entry", () => {
  const { lamp } = makeLamp()
  let previous: (() => unknown) | undefined
  function Switch() {
    const view = useActor(lamp)
    if (view.is("off") && view.accepts("toggle")) previous ??= view.send.toggle
    return view.match({
      off: ({ send }) => <button onClick={() => send.toggle()}>Light</button>,
      on: ({ send }) => <button onClick={() => send.toggle()}>Darken</button>,
    })
  }
  const screen = render(<Switch />)
  fireEvent.click(screen.getByRole("button", { name: "Light" }))
  fireEvent.click(screen.getByRole("button", { name: "Darken" }))
  expect(previous!()).toEqual({ status: "stale" })
  expect(screen.getByRole("button", { name: "Light" })).toBeDefined()
  screen.unmount()
})

it("matches optional child views on the server and follows their own commits on mount", () => {
  const door = machine("closed", { closed: { open: "opened" }, opened: { close: "closed" } })
  const home = machine("inside", { inside: { door: child(door), leave: "outside" }, outside: {} })
  function Home() {
    const view = useMachine(home)
    return view.match({
      inside: ({ children, send }) => (
        <>
          {children.door?.match({
            closed: ({ send }) => <button onClick={() => send.open()}>Open</button>,
            opened: () => <button onClick={() => send.leave()}>Leave</button>,
          }) ?? "Mounting"}
        </>
      ),
      outside: () => <p>Outside</p>,
    })
  }
  expect(renderToString(<Home />)).toContain("Mounting")
  const screen = render(<Home />)
  fireEvent.click(screen.getByRole("button", { name: "Open" }))
  fireEvent.click(screen.getByRole("button", { name: "Leave" }))
  expect(screen.getByText("Outside")).toBeDefined()
  screen.unmount()
})

it("observes a shared actor and the declared children of its children", () => {
  const lamp = machine("off", { off: { light: "on" }, on: {} })
  const room = machine("inside", { inside: { lamp: child(lamp) } })
  const house = machine("home", { home: { room: child(room), leave: "away" }, away: {} })
  const app = actor(house, { run: "observed" })
  function House() {
    const view = useActor(app)
    return view.match({
      home: ({ children, send }) => {
        const light = children.room?.children.lamp
        if (!light) return <p>Loading</p>
        if (light.accepts("light")) return <button onClick={() => light.send.light()}>Dim</button>
        return <button onClick={() => send.leave()}>Lit</button>
      },
      away: () => <p>Away</p>,
    })
  }
  expect(renderToString(<House />)).toContain("Loading")
  const screen = render(<House />)
  fireEvent.click(screen.getByRole("button", { name: "Dim" }))
  fireEvent.click(screen.getByRole("button", { name: "Lit" }))
  expect(screen.getByText("Away")).toBeDefined()
  screen.unmount()
})

it("renders only the active group's arms and leaves through a shared action", () => {
  function Player() {
    const view = useMachine(player)
    if (view.is(player.groups.active))
      return view.match({
        "active.buffering": ({ send }) => <button onClick={() => send.ready()}>Ready</button>,
        "active.playing": ({ send }) => <button onClick={() => send.pause()}>Pause</button>,
        "active.seeking": ({ send }) => <button onClick={() => send.wait()}>Wait</button>,
      })
    return <button onClick={() => view.send.play?.()}>Play</button>
  }
  const screen = render(<Player />)
  for (const name of ["Play", "Ready", "Pause"])
    fireEvent.click(screen.getByRole("button", { name }))
  expect(screen.getByRole("button", { name: "Play" })).toBeDefined()
  screen.unmount()
})

it("a retained child view can render its last state but cannot affect its replacement", () => {
  const light = machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
  const panel = machine("open", { open: { lamp: child(light), reset: to("open") } })
  const app = actor(panel)
  const lamp = app.children.lamp!
  function Lamp() {
    const { state, send } = useActor(lamp)
    const [status, setStatus] = useState("")
    return (
      <>
        <button onClick={() => setStatus(send.toggle().status)}>{state}</button>
        <output>{status}</output>
      </>
    )
  }
  app.attempt("reset")
  const screen = render(<Lamp />)
  fireEvent.click(screen.getByRole("button", { name: "off" }))
  expect(screen.getByRole("status").textContent).toBe("stale")
  expect(app.children.lamp!.get().state).toBe("off")
  screen.unmount()
  app.stop()
})

it("a keyed watch restarts when its key changes while a keyless watch stays active", () => {
  const panel = machine(
    { state: "open", data: { room: "A" } },
    {
      open: on(data<{ room: string }>, {
        refresh: stay((_, { room }: { room: string }) => ({ room })),
        panel: watch({}),
        room: watch({ key: ({ room }) => room }),
      }),
    },
  )
  const starts: string[] = []
  function Panel({ room }: { room: string }) {
    const { send } = useMachine(panel, {
      watch: {
        panel: () => {
          starts.push("panel")
        },
        room: ({ room: current }) => {
          starts.push(current)
        },
      },
    })
    return <button onClick={() => send.refresh({ room })}>Refresh</button>
  }
  const screen = render(<Panel room="A" />)
  const refresh = screen.getByRole("button", { name: "Refresh" })
  fireEvent.click(refresh)
  expect(starts).toEqual(["panel", "A"])
  screen.rerender(<Panel room="B" />)
  fireEvent.click(refresh)
  expect(starts).toEqual(["panel", "A", "B"])
  screen.unmount()
})

const page = machine("idle", {
  idle: { load: "loading" },
  loading: { read: task(data<string>, { done: "ready", fail: "idle" }) },
  ready: {},
})
type PageProps = { read: () => Promise<string>; onRead: (text: string) => void }

it("runs the default service when a component's optional prop is left out", async () => {
  const model = machine("loading", {
    loading: { read: run(async () => "Hello", { done: "ready", fail: "failed" }) },
    ready: {},
    failed: {},
  })
  function Page({ read }: { read?: () => Promise<string> }) {
    const view = useMachine(model, { tasks: { read } })
    return <output>{view.state === "ready" ? view.data : "Loading"}</output>
  }
  const screen = render(<Page />)
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Hello"))
  screen.unmount()
})

// React runs these effects before useMachine subscribes.
it.each(["a child's effect", "a layout effect"])(
  "reports a task started from %s",
  async (place) => {
    const read = vi.fn(async () => "Hello")
    async function load(view: ViewOf<typeof page>, onRead: PageProps["onRead"]) {
      const outcome = await view.send.load?.().tasks.read
      if (outcome?.status === "done") onRead(outcome.value)
    }
    function Loader({ view, onRead }: { view: ViewOf<typeof page>; onRead: PageProps["onRead"] }) {
      useEffect(() => void load(view, onRead), [])
      return null
    }
    function Page({ read, onRead }: PageProps) {
      const view = useMachine(page, { tasks: { read } })
      useLayoutEffect(() => {
        if (place === "a layout effect") void load(view, onRead)
      }, [])
      return place === "a child's effect" && <Loader view={view} onRead={onRead} />
    }
    function Screen() {
      const [text, setText] = useState("Loading")
      return (
        <>
          <output>{text}</output>
          <Page read={read} onRead={setText} />
        </>
      )
    }
    const screen = render(
      <StrictMode>
        <Screen />
      </StrictMode>,
    )
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Hello"))
    expect(read).toHaveBeenCalledOnce()
    screen.unmount()
  },
)

it.skipIf(!Activity)("reports a task sent from a hidden Activity once it is shown", async () => {
  const read = vi.fn(async () => "Hello")
  const texts: string[] = []
  let load = () => {}
  function Page() {
    const { send } = useMachine(page, { tasks: { read } })
    load = () =>
      void send.load?.().tasks.read.then((outcome) => {
        if (outcome.status === "done") texts.push(outcome.value)
      })
    return null
  }
  const display = (mode: "visible" | "hidden") => (
    <Activity mode={mode}>
      <Page />
    </Activity>
  )
  const screen = render(display("visible"))
  await act(async () => screen.rerender(display("hidden")))
  // The hidden tree renders again and gets sends for its paused machine.
  await act(async () => screen.rerender(display("hidden")))
  await act(async () => load())
  expect(read).not.toHaveBeenCalled()
  await act(async () => screen.rerender(display("visible")))
  expect(texts).toEqual(["Hello"])
  screen.unmount()
})

it("a component can run a complete machine without wiring its services again", async () => {
  const meter = machine("off", {
    off: { measure: "reading" },
    reading: on(data<number>, {
      convert: run(async (miles) => Math.round(miles * 1.609344), { done: "ready", fail: "off" }),
    }),
    ready: data<number>,
  })
  function Distance() {
    const view = useMachine(meter)
    if (view.is("ready")) return <output>{view.data} km</output>
    if (view.is("reading")) return <output>Reading</output>
    return <button onClick={() => view.send.measure(10)}>Measure</button>
  }
  const screen = render(
    <StrictMode>
      <Distance />
    </StrictMode>,
  )
  fireEvent.click(screen.getByRole("button", { name: "Measure" }))
  expect((await screen.findByText("16 km")).tagName).toBe("OUTPUT")
  screen.unmount()
})

it("a task takes the override of the latest render, and its own service without one", async () => {
  const lamp = machine("off", { off: { press: "on" }, on: {} })
  const quote = machine("idle", {
    idle: { ask: "asking" },
    asking: {
      read: run(async () => "default", { done: "told", fail: "failed" }),
      lamp: child(lamp),
    },
    told: on(data<string>, { ask: to("asking") }),
    failed: {},
  })
  type Read = () => Promise<string>
  function Quote({ read, bare }: { read?: Read | undefined; bare?: boolean }) {
    const view = useMachine(quote, bare ? {} : { tasks: { read } })
    return (
      <button onClick={() => view.send.ask?.()}>{view.is("told") ? view.data : view.state}</button>
    )
  }
  const custom = async () => "custom"
  const screen = render(<Quote bare />)
  const button = screen.getByRole("button")
  for (const [props, text] of [
    [{ read: undefined }, "default"],
    [{ read: custom }, "custom"],
    [{ read: undefined }, "default"],
    [{ bare: true }, "default"],
    [{ read: custom }, "custom"],
  ] as const) {
    screen.rerender(<Quote {...props} />)
    await act(async () => void fireEvent.click(button))
    expect(button.textContent).toBe(text)
  }
  screen.unmount()
})

it("a child task takes an override that arrives after the first render", async () => {
  const quote = machine("asking", {
    asking: { read: run(async () => "default", { done: "told", fail: "failed" }) },
    told: data<string>,
    failed: {},
  })
  const page = machine("home", { home: { open: "page" }, page: { quote: child(quote) } })
  function Page({ read }: { read?: (() => Promise<string>) | undefined }) {
    const view = useMachine(page, { children: { quote: { tasks: { read } } } })
    const { quote: inner } = view.children
    if (inner?.is("told")) return <output>{inner.data}</output>
    return <button onClick={() => view.send.open?.()}>Open</button>
  }
  const screen = render(<Page />)
  screen.rerender(<Page read={async () => "custom"} />)
  await act(async () => void fireEvent.click(screen.getByRole("button")))
  expect(screen.getByRole("status").textContent).toBe("custom")
  screen.unmount()
})

it("a component runs the borrowed work of its machine and of a child", async () => {
  const api = f.resource("api", f.data<{ load(): Promise<string>; like(): void }>)
  const badge = machine("loading", {
    loading: { load: run(api)((api) => api.load(), { done: "ready", fail: "failed" }) },
    ready: data<string>,
    failed: {},
  })
  const post = machine("loading", {
    loading: {
      load: run(api)((api) => api.load(), { done: "ready", fail: "failed" }),
    },
    ready: on(data<string>, {
      like: stay((text) => f.start("send", text)),
      send: f.call(api)((api) => api.like()),
      badge: child(badge),
    }),
    failed: {},
  })
  const like = vi.fn()
  const resources = { api: f.slot({ load: async () => "Hello", like }) }
  function Post() {
    const view = useMachine(post, { resources, children: { badge: { resources } } })
    if (!view.is("ready")) return <output>{view.state}</output>
    const { badge: inner } = view.children
    return (
      <>
        <button onClick={() => view.send.like()}>Like {view.data}</button>
        <output>{inner?.is("ready") ? `Badge ${inner.data}` : "No badge"}</output>
      </>
    )
  }
  const screen = render(
    <StrictMode>
      <Post />
    </StrictMode>,
  )
  fireEvent.click(await screen.findByRole("button", { name: "Like Hello" }))
  expect(like).toHaveBeenCalledOnce()
  expect(await screen.findByText("Badge Hello")).toBeDefined()
  screen.unmount()
})

it("a component starts a call that needs no resource", () => {
  const sounds: string[] = []
  const door = machine("closed", {
    closed: { open: to("open", () => f.start("creak", undefined)) },
    open: { creak: f.call(() => void sounds.push("creak")) },
  })
  function Door() {
    const view = useMachine(door)
    return <button onClick={() => view.send.open?.()}>{view.state}</button>
  }
  const screen = render(<Door />)
  fireEvent.click(screen.getByRole("button", { name: "closed" }))
  expect(screen.getByRole("button", { name: "open" })).toBeDefined()
  expect(sounds).toEqual(["creak"])
  screen.unmount()
})
