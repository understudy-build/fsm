// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { fireEvent, screen } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import { actor, batch, element, mount, source } from "@understudy-build/fsm/dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { layout } from "../examples/panel.js"

/** The browser's side of the wire. It can still notify after a disconnect. */
class Observer {
  static all: Observer[] = []
  node: Element | undefined
  options: ResizeObserverOptions | undefined
  live = false
  readonly tell: (width: number) => void
  constructor(notify: ResizeObserverCallback) {
    this.tell = (width) =>
      notify([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver)
    Observer.all.push(this)
  }
  observe(node: Element, options?: ResizeObserverOptions) {
    Object.assign(this, { node, options, live: true })
  }
  unobserve() {}
  disconnect() {
    this.live = false
  }
}
function store<T>(value: T) {
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
    set(next: T) {
      value = next
      for (const notify of listeners) notify()
    },
  }
}
const stops: (() => void)[] = []
beforeEach(() => {
  Observer.all = []
  vi.stubGlobal("ResizeObserver", Observer)
})
afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop()
  vi.unstubAllGlobals()
})

function page() {
  const panel = element<HTMLElement>()
  const session = f.actor(layout, { resources: { panel } })
  const version = store(1)
  stops.push(() => session.stop())
  function Page() {
    const view = actor(session)
    const shown = source(version)
    return (
      <main>
        <output>{view.state === "open" ? `${view.data.width} / ${view.data.pressed}` : "-"}</output>
        {[shown].map((id) => (
          <section key={id} aria-label="Panel" ref={panel} />
        ))}
      </main>
    )
  }
  const show = () => {
    const stop = mount(document.body, () => <Page />)
    stops.push(stop)
    return stop
  }
  return {
    session,
    show,
    replace: () => version.set(version.get() + 1),
    node: () => screen.getByRole("region", { name: "Panel" }),
    text: () => screen.getByRole("status").textContent,
    live: () => Observer.all.filter(({ live }) => live),
  }
}

it.each(["state", "node"])("measures when the %s comes first", (first) => {
  const { session, show, node, live, text } = page()
  if (first === "state") {
    session.attempt("open")
    expect(live()).toEqual([])
    show()
  } else {
    show()
    expect(live()).toEqual([])
    session.attempt("open")
  }
  expect(live().map((observer) => observer.node)).toEqual([node()])
  live()[0]!.tell(120)
  fireEvent.pointerDown(node())
  expect(text()).toBe("120 / 1")
})

it("reads a changed step in the running observer, and restarts it only for a changed box", () => {
  const { session, show, node, live, text } = page()
  show()
  session.attempt("open")
  const [first] = live()
  session.attempt("snap", 50)
  first!.tell(120)
  expect(text()).toBe("100 / 0")
  expect(live()).toEqual([first])
  session.attempt("measureBy", "border-box")
  expect(first!.live).toBe(false)
  expect(live().map(({ options }) => options)).toEqual([{ box: "border-box" }])
  first!.tell(999)
  fireEvent.pointerDown(node())
  expect(text()).toBe("100 / 1")
})

it("moves both subscriptions to a replacement and ignores the old node", () => {
  const { session, show, replace, node, live, text } = page()
  show()
  session.attempt("open")
  const [old, observer] = [node(), live()[0]!]
  observer.tell(80)
  replace()
  expect(node()).not.toBe(old)
  expect(live().map((observer) => observer.node)).toEqual([node()])
  observer.tell(999)
  fireEvent.pointerDown(old)
  expect(text()).toBe("80 / 0")
  fireEvent.pointerDown(node())
  expect(text()).toBe("80 / 1")
})

it("stops with the state while the node stays, and with the node while the state stays", () => {
  const { session, show, node, live, text } = page()
  const hide = show()
  session.attempt("open")
  const [first] = live()
  session.attempt("close")
  expect(first!.live).toBe(false)
  first!.tell(999)
  fireEvent.pointerDown(node())
  expect(text()).toBe("-")
  session.attempt("open")
  expect(live()).toHaveLength(1)
  hide()
  expect(live()).toEqual([])
  expect(session.get().state).toBe("open")
  show()
  expect(live().map((observer) => observer.node)).toEqual([node()])
})

it("starts nothing for a state that came and went before the node", () => {
  const { session, show } = page()
  session.attempt("open")
  session.attempt("close")
  show()
  expect(Observer.all).toEqual([])
})

it("starts nothing when the state opens and closes within one update", () => {
  const { session, show } = page()
  show()
  batch(() => {
    session.attempt("open")
    session.attempt("close")
  })
  expect(Observer.all).toEqual([])
})
