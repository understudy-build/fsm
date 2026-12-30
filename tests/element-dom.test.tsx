// @vitest-environment happy-dom
/** @jsxImportSource @understudy-build/fsm/dom */
import { fireEvent, screen } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import { batch, element, machine, mount, source, type ElementRef } from "@understudy-build/fsm/dom"
import { afterEach, expect, it } from "vitest"

import { lower } from "../src/compiler/lower.js"

const stops: (() => void)[] = []
function show(render: () => Node) {
  const close = mount(document.body, render)
  stops.push(close)
  return close
}
afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop()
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

type Draft = { readonly value: string; readonly invalid: boolean }
const name = f.resource("name", f.data<{ readonly focus: () => void }>)
/** Keeps only capitals, so the page has to correct what the user typed. */
const signup = f.machine("closed", {
  closed: { open: f.to("editing", () => f.start("focus", { value: "", invalid: false })) },
  editing: f.on(f.data<Draft>, {
    type: f.stay((_, text: string) => ({ value: text.toUpperCase(), invalid: false })),
    submit: f.stay(({ value }) => f.start("point", { value, invalid: true })),
    focus: name.call((name) => name.focus()),
    // A correction in the same update takes the rejection back.
    point: name.call((name) => name.focus(), { when: ({ invalid }) => invalid }),
    close: "closed",
  }),
})

function form() {
  const failing = store(false)
  const seen: unknown[] = []
  function check(broken: boolean) {
    if (broken) throw new Error("Cannot render")
    return "Name"
  }
  type FieldsProps = {
    draft: Draft
    name: ElementRef<HTMLInputElement>
    onType: (text: string) => void
  }
  function Fields({ draft, name, onType }: FieldsProps) {
    const broken = source(failing)
    return (
      <label>
        {check(broken)}
        <input
          ref={name}
          value={draft.value}
          aria-invalid={draft.invalid ? "true" : "false"}
          onInput={(event) => onType(event.currentTarget.value)}
          onFocus={({ currentTarget: input }) => {
            seen.push([input.value, input.getAttribute("aria-invalid")])
          }}
        />
      </label>
    )
  }
  function Page() {
    const name = element<HTMLInputElement>()
    const view = machine(signup, { resources: { name } })
    const { open, type, submit, close } = view.send
    return (
      <main>
        <button onClick={() => open?.()}>Open</button>
        <button onClick={() => submit?.()}>Submit</button>
        <button onClick={() => close?.()}>Close</button>
        <button
          onClick={() => {
            submit?.()
            type?.("fixed")
          }}
        >
          Submit and fix
        </button>
        {view.state === "editing" && (
          <Fields draft={view.data} name={name} onType={(text) => type?.(text)} />
        )}
      </main>
    )
  }
  const close = show(() => <Page />)
  return {
    close,
    failing,
    seen,
    click: (name: string) => fireEvent.click(screen.getByRole("button", { name })),
    field: () => screen.getByRole<HTMLInputElement>("textbox"),
    away: () => screen.getByRole("button", { name: "Open" }).focus(),
  }
}

it("focuses a field that the same step brings to the page", () => {
  const { click, field, seen } = form()
  click("Open")
  expect(document.activeElement).toBe(field())
  expect(seen).toEqual([["", "false"]])
})

it("focuses on each equal rejection, after the page corrected the control", () => {
  const { click, field, seen, away } = form()
  click("Open")
  seen.length = 0
  for (let attempt = 0; attempt < 2; attempt++) {
    away()
    batch(() => {
      fireEvent.input(field(), { target: { value: "stray" } })
      click("Submit")
    })
  }
  // The second time the machine keeps its value, so only the control has to change back.
  expect(seen).toEqual([
    ["STRAY", "true"],
    ["STRAY", "true"],
  ])
  expect(document.activeElement).toBe(field())
})

it("drops the focus when the same update corrects the rejection", () => {
  const { click, field, seen, away } = form()
  click("Open")
  seen.length = 0
  away()
  click("Submit and fix")
  expect(field().value).toBe("FIXED")
  expect(seen).toEqual([])
})

it.each(["form closes", "page goes"])("drops the focus when the %s in the same update", (end) => {
  const { click, seen, close, away } = form()
  click("Open")
  seen.length = 0
  away()
  batch(() => {
    click("Submit")
    if (end === "page goes") close()
    else click("Close")
  })
  expect(seen).toEqual([])
})

it("drops the focus of a failed render and does not replay it on recovery", () => {
  const { click, failing, field, seen, away } = form()
  click("Open")
  seen.length = 0
  away()
  expect(() =>
    batch(() => {
      click("Submit")
      failing.set(true)
    }),
  ).toThrow("Cannot render")
  failing.set(false)
  expect(field().getAttribute("aria-invalid")).toBe("true")
  expect(seen).toEqual([])
  click("Submit")
  expect(seen).toEqual([["", "true"]])
})

it("maps each element once and gives a new value for the next one", () => {
  const video = element<HTMLVideoElement>()
  const mapped: Element[] = []
  const player = video.map((node) => {
    mapped.push(node)
    return { pause: () => node.pause() }
  })
  const version = store(1)
  const seen: unknown[] = []
  stops.push(player.subscribe(() => seen.push(player.get())))
  function Page() {
    const id = source(version)
    return (
      <main>
        <video key={id} ref={video} />
      </main>
    )
  }
  expect(player.get()).toBeUndefined()
  const close = show(() => <Page />)
  const first = player.get()
  expect(player.get()).toBe(first)
  const node = video.get()
  version.set(2)
  const second = player.get()
  expect(second).not.toBe(first)
  expect(mapped).toEqual([node, video.get()])
  close()
  expect(player.get()).toBeUndefined()
  expect(seen).toEqual([first, second, undefined])
})

it("keeps the element of a new page when the old page leaves after it", () => {
  const field = element<HTMLInputElement>()
  const first = show(() => <input aria-label="First" ref={field} />)
  show(() => <input aria-label="Second" ref={field} />)
  first()
  expect(field.get()).toBe(screen.getByRole("textbox", { name: "Second" }))
})

it("never lends an element whose first render failed", () => {
  const field = element<HTMLInputElement>()
  let told = 0
  stops.push(field.subscribe(() => told++))
  function broken(): string {
    throw new Error("Cannot render")
  }
  expect(() =>
    show(() => (
      <main>
        <input ref={field} />
        {broken()}
      </main>
    )),
  ).toThrow("Cannot render")
  expect(field.get()).toBeUndefined()
  expect(told).toBe(0)
})

it("supplies a map written inside the component that shows the element", () => {
  const calls: string[] = []
  function Page() {
    const input = element<HTMLInputElement>()
    const view = machine(signup, {
      resources: { name: input.map((node) => ({ focus: () => calls.push("focus " + node.id) })) },
    })
    return (
      <main>
        <button onClick={() => view.send.open?.()}>Open</button>
        {view.state === "editing" && <input id="name" ref={input} />}
      </main>
    )
  }
  show(() => <Page />)
  fireEvent.click(screen.getByRole("button"))
  expect(calls).toEqual(["focus name"])
})

it("rejects a changing ref and accepts the same place with lend", () => {
  const list = (prop: string) => () =>
    lower(
      `import { machine, elements } from "@understudy-build/fsm/dom"
function List() { const rows = elements(); const view = machine(model)
  return <ul lend={rows.of(view.data)}>{view.data.map(hit =>
    <li key={hit.id} ${prop}={rows.at(hit.id)}/>)}</ul> }`,
      { file: "view.tsx" },
    )
  expect(list("ref")).toThrow("This ref captures hit.id,")
  expect(list("lend")).not.toThrow()
})

it("rebinds after replacement even if both elements map to the same value", () => {
  const panel = element<HTMLDivElement>()
  const channel = f.resource("channel", f.data<string>)
  const history: string[] = []
  const page = f.machine("here", {
    here: {
      watch: channel.watch()((name) => {
        history.push("enter " + name)
        return () => {
          history.push("exit " + name)
        }
      }, {}),
    },
  })
  const version = store(1)
  function Page() {
    const id = source(version)
    return (
      <main>
        <div key={id} ref={panel} />
      </main>
    )
  }
  show(() => <Page />)
  const app = f.actor(page, { resources: { channel: panel.map(() => "home") } })
  version.set(2)
  app.stop()
  expect(history).toEqual(["enter home", "exit home", "enter home", "exit home"])
})
