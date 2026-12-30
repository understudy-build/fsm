import { QueryClient } from "@tanstack/query-core"
// @vitest-environment happy-dom
import { fireEvent, screen } from "@testing-library/dom"
import { batch, mount, source } from "@understudy-build/fsm/dom"
import { afterEach, expect, it } from "vitest"

import type { Patch, Ticket, User } from "../domain.ts"
import { editing } from "./index.tsx"

const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop()
})

const user: User = { id: "maya", name: "Maya Chen", role: "agent" }
function ticket(delta: Partial<Ticket> = {}): Ticket {
  return {
    id: 7,
    version: 1,
    subject: "Refund",
    name: "Ada",
    email: "ada@example.org",
    company: "Pier",
    status: "open",
    priority: "normal",
    assignee: null,
    updated: 1,
    messages: [],
    ...delta,
  }
}

/** The real editor on a page with another field. Only the PATCH and the live ticket are ours. */
function desk() {
  const client = new QueryClient()
  const requests: ({ body: Patch } & PromiseWithResolvers<Ticket>)[] = []
  const { Tools, stop } = editing({
    account: "aster",
    client,
    user,
    patch(_, { body }) {
      const reply = Promise.withResolvers<Ticket>()
      requests.push({ body, ...reply })
      return reply.promise
    },
    refresh: () => {},
  })
  let current = ticket()
  const listeners = new Set<() => void>()
  const live = {
    get: () => current,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => void listeners.delete(notify)
    },
  }
  function set(next: Ticket) {
    current = next
    for (const notify of listeners) notify()
  }
  function Page() {
    const shown = source(live)
    return (
      <main>
        <button>Elsewhere</button>
        <Tools ticket={shown} />
      </main>
    )
  }
  const unmount = mount(document.body, () => <Page />)
  stops.push(() => {
    unmount()
    stop()
    client.clear()
  })
  const button = (name: string) => screen.getByRole("button", { name })
  fireEvent.click(button("Edit ticket"))
  const subject = screen.getByRole<HTMLInputElement>("textbox", { name: "Subject" })
  const focused: unknown[] = []
  subject.addEventListener("focus", () => {
    const id = subject.getAttribute("aria-describedby")
    focused.push({
      invalid: subject.getAttribute("aria-invalid"),
      says: id && document.getElementById(id)?.textContent,
      value: subject.value,
    })
  })
  return {
    set,
    requests,
    subject,
    focused,
    unmount,
    elsewhere: button("Elsewhere"),
    type: (value: string) => fireEvent.input(subject, { target: { value } }),
    submit: () => fireEvent.submit(subject.form!),
    click: (name: string) => fireEvent.click(button(name)),
  }
}
const invalid = { invalid: "true", says: "Enter a subject.", value: "" }

it("focuses the subject when the form opens", () => {
  const { subject } = desk()
  expect(document.activeElement).toBe(subject)
})

it("focuses after each identical rejection, once its message describes the field", () => {
  const { subject, focused, elsewhere, type, submit } = desk()
  type("")
  for (let attempt = 0; attempt < 3; attempt++) {
    elsewhere.focus()
    submit()
    expect(document.activeElement).toBe(subject)
  }
  expect(focused).toEqual([invalid, invalid, invalid])
})

it("sees the control corrected to the draft at the moment of focus", () => {
  const { subject, focused, elsewhere, type, submit } = desk()
  type("")
  elsewhere.focus()
  batch(() => {
    // The browser shows text that the draft never took.
    subject.value = "stray"
    fireEvent.input(subject, { target: { value: "" } })
    submit()
  })
  expect(focused).toEqual([invalid])
})

it("leaves focus alone after a valid submit, a conflict and a live refresh", () => {
  const { set, requests, focused, elsewhere, type, submit } = desk()
  type("")
  submit()
  focused.length = 0
  elsewhere.focus()
  set(ticket({ version: 2, priority: "high" }))
  type("Mine")
  set(ticket({ version: 3, subject: "Theirs" }))
  elsewhere.focus()
  submit()
  expect(screen.getByRole("alert").textContent).toContain("changed elsewhere")
  submit()
  expect(requests.map(({ body }) => body)).toEqual([{ version: 3, subject: "Mine" }])
  expect(focused).toEqual([])
  expect(document.activeElement).toBe(elsewhere)
})

it.each(["form closes", "page goes"])("drops the focus when the %s in the same update", (end) => {
  const { focused, type, submit, click, unmount } = desk()
  type("")
  focused.length = 0
  batch(() => {
    submit()
    if (end === "page goes") unmount()
    else click("Cancel")
  })
  expect(focused).toEqual([])
})

it("drops the focus when its render fails, and does not replay it after recovery", () => {
  const { set, focused, elsewhere, type, submit } = desk()
  type("")
  elsewhere.focus()
  const broken = {
    ...ticket(),
    get priority(): Ticket["priority"] {
      throw new Error("Bad ticket")
    },
  }
  expect(() =>
    batch(() => {
      submit()
      set(broken)
    }),
  ).toThrow("Bad ticket")
  expect(focused).toEqual([])
  set(ticket({ version: 2 }))
  expect(screen.getByRole("alert").textContent).toBe("Enter a subject.")
  expect(focused).toEqual([])
  expect(document.activeElement).toBe(elsewhere)
  submit()
  expect(focused).toEqual([invalid])
})

it("cancels focus if an edit clears the rejection before the form commits", () => {
  const { focused, elsewhere, type, submit, subject } = desk()
  type("")
  elsewhere.focus()
  batch(() => {
    submit()
    type("Corrected")
  })
  expect(subject.value).toBe("Corrected")
  expect(subject.getAttribute("aria-invalid")).toBe("false")
  expect(document.activeElement).toBe(elsewhere)
  expect(focused).toEqual([])
})
