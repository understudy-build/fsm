// @vitest-environment happy-dom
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
      work: {
        paying(invoice) {
          effects.push("pay " + invoice)
          return bank.promise
        },
        async confirming(invoice) {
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
      work: {
        paying(_, { signal }) {
          calls.push(signal)
          return new Promise<never>(() => {})
        },
        confirming: async () => ({ _tag: "paid" }) as const,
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
            each: {
              keys: ({ games }) => games,
              run(_, { signal }) {
                feeds.push(signal)
              },
            },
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
