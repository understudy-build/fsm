import { ws, type WebSocketData } from "msw/ws"
import { expect, it, vi } from "vitest"

import { watch, type WatchOf } from "../../src/activities.js"
import { group } from "../../src/compose.js"
import * as f from "../../src/index.js"
import { virtualClock } from "../../src/verify.js"
import { waitFor } from "../../src/workflow.js"
import { network, server } from "./server.js"

network()

type Quote = { symbol: string; price: number | null }
type Message = { type: "open" } | { type: "price"; price: number } | { type: "closed" }
const quote = f.data<Quote>

const ticker = f.machine(
  { state: "connecting", data: { symbol: "ACME", price: null } },
  {
    online: group(
      { connecting: f.on(quote, {}), live: f.on(quote, {}) },
      {
        follow: f.to("connecting", (_: Quote, symbol: string) => ({ symbol, price: null })),
        feed: watch<Message>()({
          input: "symbol",
          by: "type",
          match: {
            open: f.to("live", (data: Quote) => data),
            price: f.stay((data: Quote, { price }) => ({ ...data, price })),
            closed: f.to("offline", (data: Quote) => data),
          },
        }),
      },
    ),
    offline: f.on(quote, {
      reconnect: f.after(
        1_000,
        f.to("connecting", (data) => data),
      ),
    }),
  },
)

const feed: WatchOf<typeof ticker, "feed"> = (symbol, { push, signal }) => {
  const socket = new WebSocket(`ws://api.test/quotes/${symbol}`)
  socket.addEventListener("open", () => push({ type: "open" }), { signal })
  socket.addEventListener("close", () => push({ type: "closed" }), { signal })
  socket.addEventListener("message", ({ data }) => push(JSON.parse(String(data)) as Message), {
    signal,
  })
  return () => socket.close()
}

type Client = {
  symbol: string
  open: boolean
  send: (data: WebSocketData) => void
  close: () => void
}

function exchange() {
  const clients: Client[] = []
  server.use(
    ws.link("ws://api.test/quotes/:symbol").addEventListener("connection", (connection) => {
      const { client, params } = connection
      const entry: Client = {
        symbol: String(params.symbol),
        open: true,
        send: (data) => client.send(data),
        close: () => client.close(),
      }
      client.addEventListener("close", () => (entry.open = false))
      clients.push(entry)
    }),
  )
  const client = (index: number) =>
    vi.waitFor(() => clients[index] ?? Promise.reject(new Error(`${clients.length} clients`)))
  return { client, clients }
}

const price = (value: number) => JSON.stringify({ type: "price", price: value })

function open() {
  const clock = virtualClock()
  const app = f.actor(ticker, { clock, watch: { feed } })
  return { app, clock }
}

it("keeps the last price while offline, and reconnects after a second", async () => {
  const { client, clients } = exchange()
  const { app, clock } = open()
  const first = await client(0)
  await waitFor(app, "live")
  first.send(price(12))
  await expect.poll(app.get).toMatchObject({ state: "live", data: { price: 12 } })
  first.close()
  expect((await waitFor(app, "offline")).data).toEqual({ symbol: "ACME", price: 12 })
  clock.advance(999)
  expect(clients).toHaveLength(1)
  clock.advance(1)
  expect(app.get().state).toBe("connecting")
  const second = await client(1)
  await waitFor(app, "live")
  second.send(price(13))
  await expect.poll(app.get).toMatchObject({ data: { price: 13 } })
  app.stop()
})

it("closes the old socket when the symbol changes, and ignores its late prices", async () => {
  const { client, clients } = exchange()
  const { app } = open()
  const acme = await client(0)
  await waitFor(app, "live")
  app.attempt("follow", "INIT")
  expect(app.get()).toEqual({ state: "connecting", data: { symbol: "INIT", price: null } })
  // The price leaves the server before the close reaches it.
  acme.send(price(99))
  const init = await client(1)
  await expect.poll(() => acme.open).toBe(false)
  await waitFor(app, "live")
  init.send(price(5))
  await expect.poll(app.get).toMatchObject({ data: { symbol: "INIT", price: 5 } })
  expect(clients.map(({ symbol }) => symbol)).toEqual(["ACME", "INIT"])
  app.stop()
})

it("closes the socket when the actor stops, without going offline", async () => {
  const { client } = exchange()
  const { app, clock } = open()
  const socket = await client(0)
  await waitFor(app, "live")
  app.stop()
  await expect.poll(() => socket.open).toBe(false)
  expect(app.get().state).toBe("live")
  expect(clock.pending).toBe(0)
})
