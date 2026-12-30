// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { screen } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import { actor, batch, deferred, elements, mount, source } from "@understudy-build/fsm/dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { results, type Hit, type Hits } from "../examples/rows.js"

const stops: (() => void)[] = []
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
})
afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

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

const hits = (...ids: string[]): Hits => ids.map((id) => ({ id, title: "Ticket " + id }))
const settle = () => vi.runAllTimers()

/** A slow list whose rows lag behind the search, next to a deferred count that has its own pace. */
function page() {
  const rows = elements<HTMLButtonElement, Hits>()
  const session = f.actor(results, { resources: { row: rows } })
  const other = store(0)
  const broken = store(false)
  function check(broken: boolean) {
    if (broken) throw new Error("Cannot count")
    return "ok"
  }
  function List() {
    const view = actor(session)
    const list = deferred(view.data.hits)
    const ticks = source(other)
    const count = deferred(ticks)
    const failing = source(broken)
    return (
      <main onFocusin={() => session.attempt("settle")}>
        <button>Elsewhere</button>
        <output>{count}</output>
        <p>
          {view.state} {check(failing)}
        </p>
        <ul lend={rows.of(list)}>
          {list.map((hit) => (
            <li key={hit.id}>
              <button lend={rows.at(hit.id)}>{hit.title}</button>
            </li>
          ))}
        </ul>
      </main>
    )
  }
  const unmount = mount(document.body, () => <List />)
  stops.push(() => session.stop(), unmount)
  const focused: string[] = []
  document.querySelector("ul")!.addEventListener("focusin", (event) => {
    // What the page shows at the moment of focus.
    focused.push(
      (event.target as HTMLElement).textContent + " of " + document.querySelectorAll("li").length,
    )
  })
  return {
    session,
    unmount,
    focused,
    broken,
    elsewhere: screen.getByRole("button", { name: "Elsewhere" }),
    arrive: (next: Hits) => session.attempt("arrive", next),
    reveal: (id: string) => session.attempt("reveal", id),
    tick: () => other.set(other.get() + 1),
    count: () => screen.getByRole("status").textContent,
    names: () => screen.queryAllByRole("listitem").map((li) => li.textContent),
  }
}

it("focuses a retained row at once and a missing one when its result arrives", () => {
  const { arrive, reveal, focused, names } = page()
  arrive(hits("a"))
  settle()
  reveal("a")
  expect(focused).toEqual(["Ticket a of 1"])
  arrive(hits("a", "b"))
  reveal("b")
  expect(names()).toEqual(["Ticket a"])
  expect(focused).toHaveLength(1)
  settle()
  expect(focused).toEqual(["Ticket a of 1", "Ticket b of 2"])
})

it("waits through commits of a sibling and of the other deferred value", () => {
  const { arrive, reveal, focused, tick, count, session } = page()
  arrive(hits("old"))
  settle()
  tick()
  vi.advanceTimersToNextTimer()
  arrive(hits("a"))
  reveal("a")
  tick()
  expect(focused).toEqual([])
  expect(session.get().state).toBe("revealing")
  settle()
  expect(count()).toBe("2")
  expect(focused).toEqual(["Ticket a of 1"])
})

it("waits for the result it was asked about, even when both share a cached record", () => {
  const { arrive, reveal, focused, session } = page()
  const [a, b] = hits("a", "b") as [Hit, Hit]
  arrive([a])
  settle()
  const node = screen.getByRole("button", { name: "Ticket a" })
  arrive([a, b])
  reveal("a")
  expect(focused).toEqual([])
  expect(session.get().state).toBe("revealing")
  settle()
  expect(focused).toEqual(["Ticket a of 2"])
  // The element stayed. Only the result around it changed.
  expect(document.activeElement).toBe(node)
})

it.each([
  ["other rows", hits("b")],
  ["no rows", hits()],
])("ends the request when its result comes with %s", async (_, next) => {
  const { arrive, reveal, focused, session } = page()
  arrive(hits("a"))
  settle()
  arrive(next)
  reveal("a")
  expect(session.get().state).toBe("revealing")
  settle()
  await vi.waitFor(() =>
    expect(session.get()).toMatchObject({ state: "listed", data: { missed: "a" } }),
  )
  // A later search that has the row answers another question.
  arrive(hits("a"))
  settle()
  expect(focused).toEqual([])
})

it("follows only the latest intent", () => {
  const { arrive, reveal, focused } = page()
  arrive(hits("a", "b"))
  reveal("a")
  reveal("b")
  settle()
  expect(focused).toEqual(["Ticket b of 2"])
})

it("forgets a request that a newer search replaced, even if the old result comes back", () => {
  const { arrive, reveal, focused } = page()
  const first = hits("a")
  arrive(first)
  reveal("a")
  arrive(hits("b"))
  arrive(first)
  settle()
  expect(focused).toEqual([])
})

it("gives up when the user focuses something else first", () => {
  const { arrive, reveal, focused, elsewhere } = page()
  arrive(hits("a"))
  reveal("a")
  elsewhere.focus()
  settle()
  expect(focused).toEqual([])
  expect(document.activeElement).toBe(elsewhere)
})

it.each(["actor stops", "list unmounts"])("focuses nothing once the %s", (end) => {
  const { arrive, reveal, focused, session, unmount } = page()
  arrive(hits("a"))
  reveal("a")
  if (end === "actor stops") session.stop()
  else unmount()
  settle()
  expect(focused).toEqual([])
})

it("holds the focus back while the page cannot render, and gives it once it can", () => {
  const { arrive, reveal, focused, broken, session } = page()
  arrive(hits("a"))
  settle()
  expect(() =>
    batch(() => {
      reveal("a")
      broken.set(true)
    }),
  ).toThrow("Cannot count")
  expect(focused).toEqual([])
  expect(session.get().state).toBe("revealing")
  broken.set(false)
  expect(focused).toEqual(["Ticket a of 1"])
  expect(session.get().state).toBe("listed")
})

it("peeks at a row on the page, and says so when it is not there", () => {
  const { arrive, session } = page()
  const scrolled: (string | null)[] = []
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    scrolled.push(this.textContent)
  })
  arrive(hits("a"))
  settle()
  session.attempt("peek", "a")
  expect(session.get().data).not.toHaveProperty("missed")
  session.attempt("peek", "gone")
  expect(session.get().data).toHaveProperty("missed", "gone")
  arrive(hits("a", "b"))
  session.attempt("peek", "b")
  expect(session.get().data).toHaveProperty("missed", "b")
  settle()
  expect(scrolled).toEqual(["Ticket a"])
})

it("trades IDs between two elements in one commit, and tells borrowers once", () => {
  const rows = elements<HTMLButtonElement, string>()
  const swapped = store(false)
  const seen: (string | null | undefined)[] = []
  const chosen = () => rows.get({ result: "pair", id: "chosen" })
  stops.push(rows.subscribe(() => seen.push(chosen()?.textContent)))
  function Pair() {
    const swap = source(swapped)
    return (
      <div lend={rows.of("pair")}>
        <button lend={rows.at(swap ? "rest" : "chosen")}>One</button>
        <button lend={rows.at(swap ? "chosen" : "rest")}>Two</button>
      </div>
    )
  }
  const close = mount(document.body, () => <Pair />)
  stops.push(close)
  swapped.set(true)
  swapped.set(false)
  expect(seen).toEqual(["One", "Two", "One"])
  close()
  // Gone with its page, not missing from the result.
  expect(chosen()).toBeUndefined()
})

it("asks for the result around rows that have none", () => {
  const rows = elements<HTMLButtonElement, string>()
  expect(() =>
    stops.push(mount(document.body, () => <button lend={rows.at("a")}>A</button>)),
  ).toThrow("lend={rows.of(result)}")
  document.body.replaceChildren()
})
