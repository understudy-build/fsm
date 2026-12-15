// @vitest-environment happy-dom
import { player } from "../examples/player.js"
import { socket } from "../examples/socket.js"
import { store } from "../examples/socket-store.js"
import {
  group,
  actor,
  keyed,
  on,
  across,
  child,
  slot,
  emit,
  after,
  state,
  task,
  to,
  machine,
  stay,
} from "../src/index.js"
import { editor, openEditor } from "../examples/editor.js"
import { virtualClock } from "../src/verify.js"
import { act, fireEvent, render } from "@testing-library/react"
import { Activity, StrictMode, useState } from "react"
import { renderToString } from "react-dom/server"
import { expect, it, vi } from "vitest"
import { useActor, useMachine } from "../src/react.js"
import { makeLamp } from "./lamp.js"
import { paymentMachine } from "../examples/payment.js"
import { dashboard } from "../examples/scoreboards.js"

it("updates an inline selection when only its props change, without restarting work", () => {
  const { lamp, signals } = makeLamp()
  function Label({ prefix }: { prefix: string }) {
    const value = useActor(lamp, (state) => ({ text: prefix + state._tag }))
    return <button onClick={() => lamp.send("toggle")}>{value.text}</button>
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
    projections.push(state._tag)
    return { text: state._tag }
  }
  function Label() {
    const value = useActor(lamp, select)
    return <button onClick={() => lamp.send("toggle")}>{value.text}</button>
  }
  const screen = render(<Label />)
  screen.rerender(<Label />)
  expect(projections).toEqual(["off"])
  fireEvent.click(screen.getByRole("button", { name: "off" }))
  expect(projections).toEqual(["off", "on"])
  screen.unmount()
})

it("matches a state named otherwise and uses the fallback for an omitted handler", () => {
  const door = machine("closed", { closed: { open: "otherwise" }, otherwise: { close: "closed" } })
  function Door() {
    const view = useMachine(door)
    const result = view.match({ closed: () => undefined }, { otherwise: () => "other" })
    if (view.is("closed") && result !== undefined) throw new Error("fallback ran after a handler")
    return view.match(
      {
        closed: ({ actions }) => <button onClick={() => actions.open()}>Open</button>,
        otherwise: undefined,
      },
      {
        otherwise: (rest) =>
          rest.match({
            otherwise: ({ actions }) => <button onClick={() => actions.close()}>Close</button>,
          }),
      },
    )
  }
  const screen = render(<Door />)
  fireEvent.click(screen.getByRole("button", { name: "Open" }))
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(screen.getByRole("button", { name: "Open" })).toBeDefined()
  screen.unmount()
})

it("keeps a single initial request through Strict Mode replay and revokes it on deletion", () => {
  const model = machine("loading", {
    loading: { load: task({ done: "ready", fail: "failed" }), cancel: "failed" },
    ready: {},
    failed: {},
  })
  const calls: AbortSignal[] = []
  let cancel: (() => { _tag: string }) | undefined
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
          cancel = view.actions.cancel
        }}
      >
        {view.state._tag}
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
  expect(cancel?.()._tag).toBe("stale")
})

it("stops work while Activity is hidden and starts a fresh timer when shown", async () => {
  const clock = virtualClock()
  const page = machine("waiting", { waiting: { delay: after(10, "done") }, done: {} })
  function Pane() {
    const view = useMachine(page, { clock })
    return <output>{view.state._tag}</output>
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
})

it("lets cleanup update a parent on key changes and unmount without running in insertion effects", () => {
  const page = machine("open", { open: {} })
  function Pane({ id, close }: { id: number; close: () => void }) {
    useMachine(page, { key: id, work: on({ open: () => close }) })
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
    const {
      state: { _tag },
      actions,
    } = useActor(lamp)
    const { toggle } = actions
    return <button onClick={() => toggle()}>{_tag}</button>
  }
  function Label() {
    const { text } = useActor(lamp, (state) => ({ text: state._tag.toUpperCase() }))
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
    const { state, actions } = useMachine(paymentMachine, {
      tasks: {
        pay(invoice) {
          effects.push("pay " + invoice)
          return bank.promise
        },
        async confirm(invoice) {
          effects.push(name + " confirm " + invoice)
          return { _tag: "redirect", url: "/receipt" } as const
        },
      },
      onOutput: {
        redirect: ({ url }) => effects.push(name + " " + url),
        payFailed: ({ error }) => effects.push(String(error)),
      },
    })
    return <button onClick={() => actions.pay?.({ invoice: "42" })}>{state._tag}</button>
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

it("renders an initial task without running it on the server and revokes its actions on close", () => {
  const calls: AbortSignal[] = []
  let cancel: (() => { readonly _tag: string }) | undefined
  function Checkout() {
    const { state, actions } = useMachine(paymentMachine, {
      initial: { _tag: "paying", invoice: "42" },
      tasks: {
        pay(_, { signal }) {
          calls.push(signal)
          return new Promise<never>(() => {})
        },
        confirm: async () => ({ _tag: "paid" }) as const,
      },
      onOutput() {},
    })
    return (
      <button
        onClick={() => {
          cancel = actions.cancel
        }}
      >
        {state._tag}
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
  expect(cancel?.()._tag).toBe("stale")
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
    failed: state<{ message: string }>()({}),
  })
  function Screen({ enabled }: { enabled: boolean }) {
    const tasks = { fetch: async () => {} }
    // Simulate an untyped consumer changing the worker layout under the same key.
    if (!enabled) Reflect.deleteProperty(tasks, "fetch")
    const view = useMachine(load, { tasks })
    if (view.is("failed")) return <output>{view.state.message}</output>
    return <button onClick={() => view.actions.start?.()}>Start</button>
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
    const { state } = useMachine(
      dashboard,
      live
        ? {
            each: keyed({
              keys: ({ games }) => games,
              run(_, { signal }) {
                feeds.push(signal)
              },
            }),
          }
        : {},
    )
    return <output>{state.games.join(", ")}</output>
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
    const { state, actions } = useActor(app)
    return <button onClick={() => actions.edit({ draft: "A" })}>{state._tag}</button>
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
  screen.send("close")
  expect(writes[0]?.aborted).toBe(true)
  screen.stop()
})

it("exposes a keyed view per game and revokes the old buttons on removal", () => {
  const match = machine("off", { off: { play: "live" }, live: { pause: "off" } })
  let pause: (() => { _tag: string }) | undefined
  function Board() {
    const { state, actions, children } = useMachine(dashboard, {
      each: keyed({ keys: ({ games }) => games, run: slot(match, { as: "games" }) }),
    })
    return (
      <>
        <button
          onClick={() => {
            const remove = state.games.length === 2
            if (remove) pause = children.games?.get("A")?.actions.pause
            actions.show({ games: remove ? ["B"] : ["B", "A"] })
          }}
        >
          Toggle A
        </button>
        {state.games.map((id) => {
          const game = children.games?.get(id)
          if (!game) return null
          const toggle = game.actions.play ?? game.actions.pause
          return (
            <button key={id} onClick={() => toggle()}>
              {id} {game.state._tag}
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
  expect(pause?.()._tag).toBe("stale")
  expect(view.getByRole("button", { name: "A off" })).toBeDefined()
  view.unmount()
})

it("removes a finished child even when its parent stays in the same visit", () => {
  const form = machine("open", { open: { ack: stay(() => ({})) } })
  const dialog = machine("asking", { asking: { approve: "approved" }, approved: {} })
  function Review() {
    const { children } = useMachine(form, {
      work: on({ open: slot(dialog, { as: "dialog", done: { approved: "ack" } }) }),
    })
    const approve = children.dialog?.actions.approve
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
            async save({ current }) {
              writes.push(prefix + current)
            },
          },
        },
      },
    })
    const draft = children.draft
    return draft ? (
      <button onClick={() => draft.actions.edit({ draft: "A" })}>{draft.state._tag}</button>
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

it("reports colliding names without losing the live child's actions", () => {
  const light = machine("off", { off: { switchOn: "on" }, on: {} })
  const errors: unknown[] = []
  const panel = machine("writing", { writing: {} })
  function Panel() {
    const { children } = useMachine(panel, {
      watch: across([{ from: ["writing"], run: slot(light, { as: "lamp" }) }]),
      work: on({ writing: slot(light, { as: "lamp" }) }),
      onError: (error) => errors.push(error),
    })
    const lamp = children.lamp
    return <button onClick={() => lamp?.actions.switchOn?.()}>{lamp?.state._tag}</button>
  }
  const view = render(<Panel />)
  expect(errors).toEqual([new TypeError('Child "lamp" is already active')])
  fireEvent.click(view.getByRole("button", { name: "off" }))
  expect(view.getByRole("button", { name: "on" })).toBeDefined()
  view.unmount()
})

it("uses the latest committed task and output handlers of a declared child", async () => {
  const calls: string[] = []
  const request = Promise.withResolvers<void>()
  const job = machine("ready", {
    ready: { start: "busy" },
    busy: {
      load: task({ done: to("done", () => emit({}, { _tag: "notify" })), fail: "ready" }),
    },
    done: {},
  })
  const panel = machine("closed", { closed: { open: "open" }, open: { job: child(job) } })
  function Panel({ id }: { id: string }) {
    const { actions, children } = useMachine(panel, {
      children: {
        job: {
          tasks: {
            load: () => {
              calls.push("load " + id)
              return request.promise
            },
          },
          onOutput: {
            notify: () => {
              calls.push("notify " + id)
            },
          },
        },
      },
    })
    const active = children.job
    return actions.open ? (
      <button onClick={() => actions.open?.()}>Open</button>
    ) : (
      <button onClick={() => active?.actions.start?.()}>{active?.state._tag}</button>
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
  const app = actor(socket).start()
  app.children.reader!.send({ _tag: "finish", bytes: 3 })
  const saved = await store.save(app)
  if (saved._tag !== "ok") throw Error(saved._tag)
  app.stop()
  const restored = await store.restore(saved.value)
  if (restored._tag !== "ok") throw Error(restored._tag)
  const restore = restored.value
  function Channel() {
    const { children, state } = useMachine(socket, { restore })
    const finish = children.writer?.actions.finish
    if (state._tag === "released") return <output>{state.reader.bytes + state.writer.bytes}</output>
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
  const pages = group({ opening: {}, shown: {} }, { probe: child(probe, { done: { ready: "shown" } }) })
  const panel = machine("opening", pages.states)
  const steps: string[] = []
  function Panel() {
    const { state } = useMachine(panel, { onStep: ({ event }) => steps.push(event._tag) })
    return <output>{state._tag}</output>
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

it("matches the current visit and keeps captured actions stale after re-entry", () => {
  const { lamp } = makeLamp()
  let previous: (() => unknown) | undefined
  function Switch() {
    const view = useActor(lamp)
    if (view.is("off") && view.can("toggle")) previous ??= view.actions.toggle
    return view.match({
      off: ({ actions }) => <button onClick={() => actions.toggle()}>Light</button>,
      on: ({ actions }) => <button onClick={() => actions.toggle()}>Darken</button>,
    })
  }
  const screen = render(<Switch />)
  fireEvent.click(screen.getByRole("button", { name: "Light" }))
  fireEvent.click(screen.getByRole("button", { name: "Darken" }))
  expect(previous!()).toEqual({ _tag: "stale" })
  expect(screen.getByRole("button", { name: "Light" })).toBeDefined()
  screen.unmount()
})

it("matches optional child views on the server and follows their own commits on mount", () => {
  const door = machine("closed", { closed: { open: "opened" }, opened: { close: "closed" } })
  const home = machine("inside", { inside: { door: child(door), leave: "outside" }, outside: {} })
  function Home() {
    const view = useMachine(home)
    return view.match({
      inside: ({ children, actions }) => (
        <>
          {children.door?.match({
            closed: ({ actions }) => <button onClick={() => actions.open()}>Open</button>,
            opened: () => <button onClick={() => actions.leave()}>Leave</button>,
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
  const app = actor(house)
  function House() {
    const view = useActor(app)
    return view.match({
      home: ({ children, actions }) => {
        const light = children.room?.children.lamp
        if (!light) return <p>Loading</p>
        if (light.can("light")) return <button onClick={() => light.actions.light()}>Dim</button>
        return <button onClick={() => actions.leave()}>Lit</button>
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
        "active.buffering": ({ actions }) => <button onClick={() => actions.ready()}>Ready</button>,
        "active.playing": ({ actions }) => <button onClick={() => actions.pause()}>Pause</button>,
        "active.seeking": ({ actions }) => <button onClick={() => actions.wait()}>Wait</button>,
      })
    return <button onClick={() => view.actions.play?.()}>Play</button>
  }
  const screen = render(<Player />)
  for (const name of ["Play", "Ready", "Pause"]) fireEvent.click(screen.getByRole("button", { name }))
  expect(screen.getByRole("button", { name: "Play" })).toBeDefined()
  screen.unmount()
})

it("a retained child view can render its last state but cannot affect its replacement", () => {
  const light = machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
  const panel = machine("open", { open: { lamp: child(light), reset: "open" } })
  const app = actor(panel).start()
  const lamp = app.children.lamp!
  function Lamp() {
    const { state, actions } = useActor(lamp)
    const [status, setStatus] = useState("")
    return (
      <>
        <button onClick={() => setStatus(actions.toggle()._tag)}>{state._tag}</button>
        <output>{status}</output>
      </>
    )
  }
  app.send("reset")
  const screen = render(<Lamp />)
  fireEvent.click(screen.getByRole("button", { name: "off" }))
  expect(screen.getByRole("status").textContent).toBe("stale")
  expect(app.children.lamp!.get()._tag).toBe("off")
  screen.unmount()
  app.stop()
})

it("a keyed watch follows committed props while a keyless watch stays active", () => {
  const panel = machine("open", { open: { refresh: "open" } })
  const starts: string[] = []
  function Panel({ room }: { room: string }) {
    const { actions } = useMachine(panel, {
      watch: across([
        {
          from: ["open"],
          run: () => {
            starts.push("panel")
          },
        },
        {
          from: ["open"],
          key: () => room,
          run: () => {
            starts.push(room)
          },
        },
      ]),
    })
    return <button onClick={() => actions.refresh()}>Refresh</button>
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
