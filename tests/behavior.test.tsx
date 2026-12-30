// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import * as f from "@understudy-build/fsm"
import { check, sample } from "@understudy-build/fsm/check"
import { child } from "@understudy-build/fsm/compose"
import { actor, onDispose } from "@understudy-build/fsm/dom"
import { expect, it } from "vitest"

import { checkout as order } from "../examples/quote.js"
import { checkSave } from "../examples/save.check.js"

it("checks a real Save screen, including failed writes and retries through repeated visits", () => {
  expect(checkSave()).toMatchObject({ status: "checked", schedules: 6 })
})

it("finds the shortest failing path including a service reply and a miswired Retry", () => {
  const save = f.machine("idle", {
    idle: { delay: "confirmation", submit: "saving" },
    confirmation: { confirm: "saving" },
    saving: { persist: f.task({ done: "saved", fail: "failed" }) },
    failed: { retry: "saving", discard: "idle" },
    saved: {},
  })
  const mounts = new Set<object>()
  function Save({ session }: { session: f.ActorOf<typeof save> }) {
    onDispose(() => {
      mounts.delete(session)
    })
    const view = actor(session)
    const { submit, retry, discard, delay, confirm } = view.send
    return (
      <>
        {delay && <button onClick={delay}>Delay</button>}
        {confirm && <button onClick={confirm}>Confirm</button>}
        {submit && <button onClick={submit}>Save</button>}
        {retry && <button onClick={discard}>Retry</button>}
        <output>{view.state}</output>
      </>
    )
  }
  const result = check(save, {
    render: (session) => {
      mounts.add(session)
      return <Save session={session} />
    },
    actions: [sample("Delay"), sample("Confirm"), sample("Save"), sample("Retry")],
    tasks: { persist: [{ value: undefined }, { error: "Offline" }] },
    invariants: {
      "Retry starts a new write": ({ action, pending }) =>
        action?.kind !== "click" ||
        action.name !== "Retry" ||
        pending.some((job) => job.name === "persist"),
    },
  })
  expect(result).toMatchObject({
    status: "broken",
    kind: "invariant",
    invariant: "Retry starts a new write",
    trace: [sample("Save"), { kind: "settle", name: "persist", error: "Offline" }, sample("Retry")],
  })
  expect(document.body.children).toHaveLength(0)
  expect(mounts.size).toBe(0)
})

const checkout = f.machine("review", {
  review: { pay: "paying" },
  paying: { bank: f.task({ done: "paid", fail: "review" }), cancel: "confirm" },
  confirm: { back: "review" },
  paid: {},
})

function Checkout({
  session,
  available,
}: {
  session: f.ActorOf<typeof checkout>
  available: boolean
}) {
  const view = actor(session)
  const { pay, cancel, back } = view.send
  return (
    <>
      {pay && <button onClick={pay}>Pay</button>}
      {cancel && (
        <button disabled={!available} onClick={cancel}>
          Cancel
        </button>
      )}
      {back && <button onClick={back}>Back</button>}
      <output>{view.state}</output>
    </>
  )
}

function pay({
  available = true,
  ...limits
}: { available?: boolean; depth?: number; maxSchedules?: number } = {}) {
  return check(checkout, {
    render: (session) => <Checkout session={session} available={available} />,
    actions: [sample("Pay"), sample("Cancel"), sample("Back")],
    tasks: { bank: [{ value: undefined }, { error: "Denied" }] },
    exit: ({ state }) => state === "review" || state === "paid",
    ...limits,
  })
}

it("keeps a bank response out of the user's exit paths and follows multiple available controls", () => {
  expect(pay({ available: false })).toMatchObject({
    status: "broken",
    kind: "exit",
    trace: [sample("Pay")],
  })
  expect(pay().status).toBe("checked")
})

it("reports an incomplete search instead of deciding exit reachability at a limit", () => {
  expect(pay({ depth: 1 })).toMatchObject({ status: "limited", reason: "depth" })
  expect(pay({ maxSchedules: 0 })).toMatchObject({
    status: "limited",
    reason: "maxSchedules",
    schedules: 0,
  })
  expect(pay({ maxSchedules: 3 })).toMatchObject({
    status: "limited",
    reason: "maxSchedules",
    schedules: 3,
  })
})

it("enters sampled text by its accessible name and advances the simulator to the deadline", () => {
  const title = f.machine("editing", {
    editing: { edit: "waiting" },
    waiting: f.on(f.data<string>, { delay: f.after(25, "expired") }),
    expired: {},
  })
  function Form({ session }: { session: f.ActorOf<typeof title> }) {
    const view = actor(session)
    const { edit } = view.send
    return (
      <>
        {edit && <input aria-label="Title" onInput={(e) => edit(e.currentTarget.value)} />}
        <output>{view.state === "waiting" ? view.data : view.state}</output>
      </>
    )
  }
  const edit = sample("Title", { value: "Budget" })
  const result = check(title, {
    render: (session) => <Form session={session} />,
    actions: [edit],
    invariants: {
      "Shows edited text": ({ state, page }) =>
        state !== "waiting" || page.getByRole("status").textContent === "Budget",
      "Keeps edits": ({ state }) => state !== "expired",
    },
  })
  expect(result).toMatchObject({
    status: "broken",
    invariant: "Keeps edits",
    trace: [edit, { kind: "advance", ms: 25 }],
  })
})

it("can press a control between two timer deliveries at the same instant", () => {
  const request = f.machine("debouncing", {
    debouncing: { wait: f.after(10, "loading") },
    loading: { timeout: f.after(0, "expired"), cancel: "cancelled" },
    expired: {},
    cancelled: {},
  })
  function Page({ session }: { session: f.ActorOf<typeof request> }) {
    const view = actor(session)
    const { cancel } = view.send
    return (
      <>
        {cancel && <button onClick={cancel}>Cancel</button>}
        <output>{view.state}</output>
      </>
    )
  }
  const cancel = sample("Cancel")
  expect(
    check(request, {
      render: (session) => <Page session={session} />,
      actions: [cancel],
      invariants: { "Cannot cancel": ({ state }) => state !== "cancelled" },
    }),
  ).toMatchObject({
    status: "broken",
    kind: "invariant",
    trace: [{ kind: "advance", ms: 10, through: 1 }, cancel],
  })
})

it("keeps the original exception and the control that raised it", () => {
  const request = f.machine("open", { open: {} })
  const broken = new Error("Missing editor")
  const crash = sample("Open editor")
  const report = check(request, {
    render: () => (
      <button
        onClick={() => {
          throw broken
        }}
      >
        Open editor
      </button>
    ),
    actions: [crash],
  })
  expect(report).toMatchObject({ status: "crashed", cause: broken, trace: [crash] })
  expect(document.body.children).toHaveLength(0)
})

it("follows a child reply through a mounted parent's control", () => {
  const till = f.machine("open", { open: { order: child(order) } })
  function Till({ session }: { session: f.ActorOf<typeof till> }) {
    const view = actor(session)
    const sale = view.children.order
    const pay = sale?.send.checkout
    return (
      <>
        {pay && <button onClick={pay}>Pay</button>}
        <output>{sale?.state === "charged" ? sale.data.price : "-"}</output>
      </>
    )
  }
  const report = check(till, {
    render: (session) => <Till session={session} />,
    actions: [sample("Pay")],
    children: { order: { tasks: { quote: [{ value: 7 }, { value: 0 }] } } },
    invariants: {
      "Never charge zero": ({ page }) => page.getByRole("status").textContent !== "0",
    },
  })
  expect(report).toMatchObject({
    status: "broken",
    kind: "invariant",
    trace: [
      { kind: "child", name: "order", command: { kind: "settle", name: "quote", value: 0 } },
      sample("Pay"),
    ],
  })
})
