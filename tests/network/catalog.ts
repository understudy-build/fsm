import { fireEvent, waitFor, within } from "@testing-library/dom"
import { HttpResponse } from "msw/http"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import * as f from "../../src/index.js"
import { decode } from "../../src/persist.js"
import { virtualClock } from "../../src/verify.js"
import { seesAborts } from "./intercept.js"
import { endpoint } from "./server.js"

const typing = f.data<{ query: string }>
const type = f.to("typing", (_: unknown, query: string) => ({ query }))

export const catalog = f.machine("idle", {
  idle: { type },
  typing: f.on(typing, {
    type,
    pause: f.after(
      300,
      f.to("loading", (data) => data),
    ),
  }),
  loading: f.on(typing, {
    type,
    find: f.task(f.data<string[]>, {
      input: "query",
      done: f.to("ready", ({ query }, hits) => ({ query, hits })),
      fail: f.to("failed", ({ query }, error) => ({ query, message: (error as Error).message })),
    }),
  }),
  ready: f.on(f.data<{ query: string; hits: string[] }>, { type }),
  failed: f.on(f.data<{ query: string; message: string }>, {
    type,
    retry: f.to("loading", ({ query }) => ({ query })),
  }),
})

const tasks: f.TasksOf<typeof catalog> = {
  async find(query, { signal }) {
    const response = await fetch(`/catalog?q=${encodeURIComponent(query)}`, { signal })
    if (!response.ok) throw new Error("The catalog is closed")
    const decoded = await decode(z.array(z.string()), await response.json())
    if (decoded.status !== "ok") throw new Error("The catalog sent nonsense")
    return decoded.value
  },
}

export function session() {
  const clock = virtualClock()
  return { clock, app: f.actor(catalog, { clock, tasks }) }
}

export const options = (clock: f.Clock) => ({ clock, tasks })
export type CatalogProps = { app: f.ActorOf<typeof catalog> } | { clock: f.Clock }

/** What each framework renders: a text box, the hits, a status and an alert with its button. */
export function screen(view: f.ViewOf<typeof catalog>) {
  return {
    query: view.state === "idle" ? "" : view.data.query,
    hits: view.state === "ready" ? view.data.hits : [],
    status: view.state === "loading" ? "Searching…" : "",
    alert: view.state === "failed" ? view.data.message : "",
    type: (query: string) => void view.send.type(query),
    retry: () => void (view.state === "failed" && view.send.retry()),
  }
}

type Mounted = { root: HTMLElement; close: () => unknown }

/** The same user, page and server for every framework. */
export function checkCatalog(framework: string, mount: (props: CatalogProps) => Mounted) {
  function open(props?: CatalogProps) {
    const clock = virtualClock()
    const { root, close } = mount(props ?? { clock })
    const ui = within(root)
    const box = () => ui.getByRole<HTMLInputElement>("textbox", { name: "Search" })
    return {
      ui,
      box,
      clock,
      close,
      type: (value: string) => fireEvent.input(box(), { target: { value } }),
      hits: () => ui.queryAllByRole("listitem").map((item) => item.textContent),
      status: () => ui.getByRole("status").textContent,
    }
  }
  /** Type a query and wait out the pause that sends it. */
  async function search({ box, clock, type }: ReturnType<typeof open>, query: string) {
    type(query)
    await waitFor(() => expect(box().value).toBe(query))
    clock.advance(300)
  }

  describe(`${framework} catalog`, () => {
    it("sends one request after a pause in typing, and shows the hits", async () => {
      const requests = endpoint("get", "/catalog")
      const page = open()
      page.type("la")
      await waitFor(() => expect(page.box().value).toBe("la"))
      page.clock.advance(299)
      await search(page, "lake")
      const request = await requests.call(0)
      expect(request.url.searchParams.get("q")).toBe("lake")
      await waitFor(() => expect(page.status()).toBe("Searching…"))
      request.reply(HttpResponse.json(["Como", "Garda"]))
      await waitFor(() => expect(page.hits()).toEqual(["Como", "Garda"]))
      expect(page.status()).toBe("")
      expect(requests.calls).toHaveLength(1)
      await page.close()
    })

    it("never shows the reply to an earlier query, and keeps the text being typed", async () => {
      const requests = endpoint("get", "/catalog")
      const page = open()
      await search(page, "la")
      const first = await requests.call(0)
      await search(page, "lake")
      const second = await requests.call(1)
      if (seesAborts) await waitFor(() => expect(first.signal.aborted).toBe(true))
      first.reply(HttpResponse.json(["Lagos"]))
      second.reply(HttpResponse.json(["Como"]))
      await waitFor(() => expect(page.hits()).toEqual(["Como"]))
      expect(page.box().value).toBe("lake")
      await page.close()
    })

    it.each([
      ["an error status", () => new HttpResponse(null, { status: 503 }), "The catalog is closed"],
      ["a malformed body", () => HttpResponse.json({ hits: 3 }), "The catalog sent nonsense"],
    ])("explains %s, and recovers on retry", async (_, response, message) => {
      const requests = endpoint("get", "/catalog")
      const page = open()
      await search(page, "lake")
      const failed = await requests.call(0)
      failed.reply(response())
      const alert = await page.ui.findByRole("alert")
      expect(alert.textContent).toContain(message)
      expect(page.box().value).toBe("lake")
      fireEvent.click(page.ui.getByRole("button", { name: "Retry" }))
      const again = await requests.call(1)
      expect(again.url.searchParams.get("q")).toBe("lake")
      again.reply(HttpResponse.json(["Como"]))
      await waitFor(() => expect(page.hits()).toEqual(["Como"]))
      expect(page.ui.queryByRole("alert")).toBeNull()
      await page.close()
    })

    it.skipIf(!seesAborts)("abandons the request when the page closes", async () => {
      const requests = endpoint("get", "/catalog")
      const page = open()
      await search(page, "lake")
      const request = await requests.call(0)
      expect(request.signal.aborted).toBe(false)
      await page.close()
      await waitFor(() => expect(request.signal.aborted).toBe(true))
      expect(page.clock.pending).toBe(0)
    })

    it("shares one request between two views, and keeps it when one closes", async () => {
      const requests = endpoint("get", "/catalog")
      const { app, clock } = session()
      const [one, two] = [open({ app }), open({ app })]
      await search({ ...one, clock }, "lake")
      const request = await requests.call(0)
      await one.close()
      request.reply(HttpResponse.json(["Como"]))
      await waitFor(() => expect(two.hits()).toEqual(["Como"]))
      expect(request.signal.aborted).toBe(false)
      expect(requests.calls).toHaveLength(1)
      await two.close()
      app.stop()
    })
  })
}
