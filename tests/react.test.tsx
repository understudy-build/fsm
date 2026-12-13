// @vitest-environment happy-dom
import { keyed, on, across, child, machine, stay } from "../src/index.js"
import { drafts } from "../examples/auto-save.js"
import { editor, openEditor } from "../examples/editor.js"
import { virtualClock } from "../src/verify.js"
import { act, fireEvent, render } from "@testing-library/react"
import { StrictMode } from "react"
import { renderToString } from "react-dom/server"
import { expect, it } from "vitest"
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
  const { screen, draft } = openEditor(
    {
      save: (_, { signal }) => {
        writes.push(signal)
        return new Promise<void>(() => {})
      },
    },
    { clock },
  )
  const app = draft()!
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
      each: keyed({ keys: ({ games }) => games, run: child(match, { as: "games" }) }),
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
      work: on({ open: child(dialog, { as: "dialog", done: { approved: "ack" } }) }),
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
      work: on({
        writing: child(drafts, {
          as: "draft",
          tasks: {
            async save({ current }) {
              writes.push(prefix + current)
            },
          },
        }),
      }),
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
  function Panel() {
    const { children } = useMachine(editor, {
      watch: across([{ from: ["writing"], run: child(light, { as: "lamp" }) }]),
      work: on({ writing: child(light, { as: "lamp" }) }),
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
