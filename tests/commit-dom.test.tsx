// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { fireEvent, screen } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import {
  afterCommit,
  batch,
  deferred,
  machine,
  mount,
  onDispose,
  source,
} from "@understudy-build/fsm/dom"
import { afterEach, expect, it, vi } from "vitest"

const stops: (() => void)[] = []
function show(render: () => Node, root: Element = document.body) {
  const close = mount(root, render)
  stops.push(close)
  return close
}
afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function store<T>(initial: T) {
  let value = initial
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
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
const status = () => screen.getByRole("status").textContent

it("focuses the invalid field during the submit event, after its error reaches the page", () => {
  const form = f.machine(
    { state: "editing", data: false },
    { editing: f.on(f.data<boolean>, { submit: f.to("editing", () => true) }) },
  )
  const seen: unknown[] = []
  function Form() {
    const { data: invalid, send } = machine(form)
    const after = afterCommit()
    let name: HTMLInputElement | undefined
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault()
          after(() => {
            seen.push([
              name?.getAttribute("aria-invalid"),
              screen.queryByRole("alert")?.textContent,
            ])
            if (name?.getAttribute("aria-invalid") === "true") name.focus()
          })
          send.submit()
          seen.push(screen.queryByRole("alert"))
        }}
      >
        <input
          aria-label="Name"
          aria-invalid={invalid ? "true" : "false"}
          ref={(node) => {
            name = node
          }}
        />
        {invalid && <p role="alert">Enter a name</p>}
        <button>Save</button>
      </form>
    )
  }
  show(() => <Form />)
  fireEvent.submit(screen.getByRole("button", { name: "Save" }).closest("form")!)
  expect(seen).toEqual([null, ["true", "Enter a name"]])
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name" }))
})

it("runs setup and ref callbacks once the whole mount and its follow-up updates are visible", () => {
  const label = store("Draft")
  const seen: string[] = []
  function Page() {
    const text = source(label)
    const after = afterCommit()
    after(() => seen.push("setup " + status()))
    return (
      <>
        <button
          ref={(node) => {
            after(() => {
              node.focus()
              seen.push("ref " + status())
            })
          }}
        >
          First
        </button>
        <output ref={() => label.set("Ready")}>{text}</output>
      </>
    )
  }
  show(() => <Page />)
  expect(seen).toEqual(["ref Ready", "setup Ready"])
  expect(document.activeElement).toBe(screen.getByRole("button"))
})

it("commits updates from one callback before the next and waits for the event to finish", () => {
  const count = store(0)
  const seen: unknown[] = []
  function Page() {
    const n = source(count)
    const after = afterCommit()
    return (
      <>
        <button
          onClick={() => {
            after(() => {
              seen.push(status())
              count.set(2)
              after(() => seen.push("nested " + status()))
            })
            after(() => seen.push(status()))
            count.set(1)
            seen.push("handler")
          }}
        >
          Go
        </button>
        <output>{n}</output>
      </>
    )
  }
  show(() => <Page />)
  click("Go")
  expect(seen).toEqual(["handler", "1", "2", "nested 2"])
})

it("drops callbacks when their component leaves, but runs those of a surviving parent", () => {
  const open = store(true)
  const seen: string[] = []
  let late: (() => void) | undefined
  function Dialog({ onClose }: { onClose: () => void }) {
    const after = afterCommit()
    late = () => after(() => seen.push("late"))
    return (
      <button
        onClick={() => {
          after(() => seen.push("dialog"))
          onClose()
        }}
      >
        Close
      </button>
    )
  }
  function Page() {
    const shown = source(open)
    const after = afterCommit()
    return (
      <main>
        {shown && (
          <Dialog
            onClose={() => {
              after(() => seen.push("page " + screen.queryAllByRole("button").length))
              open.set(false)
            }}
          />
        )}
      </main>
    )
  }
  const close = show(() => <Page />)
  late!()
  expect(seen).toEqual(["late"])
  click("Close")
  late!()
  expect(seen).toEqual(["late", "page 0"])
  open.set(true)
  close()
  late!()
  expect(seen).toEqual(["late", "page 0"])
})

it("drops a callback when its own mount fails to update, without replaying it on recovery", () => {
  const count = store(0)
  const seen: string[] = []
  const queue: (() => void)[] = []
  function check(n: number) {
    if (n === 1) throw new Error("Cannot render 1")
    return n
  }
  function Page() {
    const n = source(count)
    const after = afterCommit()
    queue.push(() => after(() => seen.push("page " + status())))
    return <output>{check(n)}</output>
  }
  function Sidebar() {
    const after = afterCommit()
    queue.push(() => after(() => seen.push("sidebar")))
    return <aside />
  }
  show(() => <Page />)
  show(() => <Sidebar />)
  function update(n: number) {
    batch(() => {
      for (const schedule of queue) schedule()
      count.set(n)
    })
  }
  expect(() => update(1)).toThrow("Cannot render 1")
  expect(status()).toBe("0")
  expect(seen).toEqual(["sidebar"])
  update(2)
  expect(seen).toEqual(["sidebar", "page 2", "sidebar"])
})

it("discards setup callbacks with a failed branch", () => {
  const broken = store(true)
  const shown = store(false)
  const seen: string[] = []
  function check(value: boolean) {
    if (value) throw new Error("Cannot render child")
    return "Child"
  }
  function Child() {
    const after = afterCommit()
    after(() => seen.push("setup"))
    const failing = source(broken)
    return <output ref={() => after(() => seen.push("ref"))}>{check(failing)}</output>
  }
  function Page() {
    const open = source(shown)
    return <main>{open && <Child />}</main>
  }
  show(() => <Page />)
  expect(() => shown.set(true)).toThrow("Cannot render child")
  expect(seen).toEqual([])
  broken.set(false)
  shown.set(false)
  shown.set(true)
  expect(status()).toBe("Child")
  expect(seen).toEqual(["ref", "setup"])
})

it("runs every callback after handler and callback errors, then reports the errors", () => {
  const seen: string[] = []
  let after!: ReturnType<typeof afterCommit>
  const count = store(0)
  function Page() {
    const n = source(count)
    const schedule = afterCommit()
    after = schedule
    return <output>{n}</output>
  }
  show(() => <Page />)
  const handler = new Error("handler")
  const callback = new Error("callback")
  let caught: unknown
  try {
    batch(() => {
      after(() => {
        throw callback
      })
      after(() => seen.push(status()!))
      count.set(1)
      throw handler
    })
  } catch (error) {
    caught = error
  }
  expect(caught).toMatchObject({ errors: [handler, callback] })
  expect(seen).toEqual(["1"])
})

it("stops callbacks that reschedule themselves forever and accepts later work", () => {
  let after!: ReturnType<typeof afterCommit>
  function Page() {
    const schedule = afterCommit()
    after = schedule
    return <main />
  }
  show(() => <Page />)
  const again = () => after(again)
  expect(() => after(again)).toThrow("did not settle")
  let ran = false
  after(() => {
    ran = true
  })
  expect(ran).toBe(true)
})

it("runs after an urgent commit while background rows are paused, and never for abandoned rows", () => {
  let elapsed = 0
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  vi.spyOn(performance, "now").mockImplementation(() => elapsed)
  const search = store("")
  const seen: string[] = []
  const prepared: string[] = []
  const removed: string[] = []
  function begin(id: string) {
    prepared.push(id)
    elapsed += 6
    return id
  }
  function Row({ id }: { id: string }) {
    const after = afterCommit()
    after(() => seen.push("setup"))
    onDispose(() => removed.push(id))
    return <li ref={() => after(() => seen.push("ref " + id))}>{begin(id)}</li>
  }
  function Page() {
    const text = source(search)
    const rows = deferred(text)
    const after = afterCommit()
    return (
      <>
        <input
          aria-label="Find"
          onInput={(event) => {
            after(() => seen.push("typed " + status()))
            search.set(event.currentTarget.value)
          }}
        />
        <output>{text}</output>
        <ul>
          {Array.from(rows).map((id) => (
            <Row key={id} id={id} />
          ))}
        </ul>
      </>
    )
  }
  show(() => <Page />)
  const type = (value: string) =>
    fireEvent.input(screen.getByRole("textbox", { name: "Find" }), { target: { value } })
  type("ab")
  vi.advanceTimersToNextTimer()
  expect(prepared).toEqual(["a"])
  type("xy")
  expect(removed).toEqual(["a"])
  expect(seen).toEqual(["typed ab", "typed xy"])
  vi.runAllTimers()
  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(["x", "y"])
  expect(seen.slice(2)).toEqual(["ref x", "ref y", "setup", "setup"])
})
