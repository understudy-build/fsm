/** @jsxImportSource @understudy-build/fsm/dom */
import { mount } from "@understudy-build/fsm/dom"

import { cache, desk, location, modes, pageSize, type Api } from "./desk.js"

// Run with: node scripts/dom.mjs tests/async/demo.tsx
// The list takes 1.5 s and a conversation 0.6 s. Searching for "fail" rejects the list.
const subjects = [
  "Refund",
  "Invoice",
  "Login",
  "Export",
  "Urgent refund",
  "Webhook",
  "Urgent login",
]
const tickets = subjects.map((subject, index) => ({
  id: index + 1,
  subject,
  text: `Can you help with this? (${subject.toLowerCase()})`,
}))

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener("abort", () => {
      clearTimeout(timer)
      reject(signal.reason)
    })
  })
}

const api: Api = {
  list: ({ q, page }) => ({
    queryKey: ["list", q, page],
    async queryFn({ signal }) {
      await wait(1500, signal)
      if (q === "fail") throw new Error("The list is unavailable.")
      const found = tickets.filter(({ subject }) => subject.toLowerCase().includes(q.toLowerCase()))
      const items = found.slice((page - 1) * pageSize, page * pageSize)
      return { items: items.map(({ id, subject }) => ({ id, subject })), total: found.length }
    },
  }),
  ticket: (id) => ({
    queryKey: ["ticket", id],
    async queryFn({ signal }) {
      await wait(600, signal)
      const ticket = tickets.find((ticket) => ticket.id === id)
      if (!ticket) throw new Error("No such ticket.")
      return ticket
    },
  }),
}

const desks = modes.map((mode) => {
  const client = cache()
  const route = location({ q: "", page: 1, id: 1 })
  return { mode, client, View: desk({ client, api, route, mode }) }
})

const page = document.body.appendChild(document.createElement("main"))
page.className = "columns"
const stops = desks.map(({ mode, client, View }) => {
  const root = page.appendChild(document.createElement("section"))
  root.setAttribute("aria-label", mode)
  const stop = mount(root, () => (
    <>
      <h1>{mode}</h1>
      <View />
    </>
  ))
  return () => {
    stop()
    client.clear()
  }
})

export function close() {
  for (const stop of stops) stop()
  page.remove()
}
