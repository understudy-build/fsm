import * as fc from "fast-check"
import { http, HttpResponse } from "msw/http"
import { expect, it } from "vitest"

import { drafts } from "../../examples/auto-save.js"
import { search } from "../../examples/search.js"
import * as f from "../../src/index.js"
import { snapshot } from "../../src/persist.js"
import { virtualClock } from "../../src/verify.js"
import { waitFor } from "../../src/workflow.js"
import { network, origin, server } from "../network/server.js"
import { limit, runs } from "./budget.js"

network()

it(
  "a search shows only the reply to its last query, whatever order the replies arrive in",
  async () => {
    const action = fc.oneof(
      { weight: 4, arbitrary: fc.record({ search: fc.constantFrom("a", "b", "c") }) },
      fc.constantFrom("cancel" as const, "retry" as const),
    )
    await fc.assert(
      fc.property(
        fc.scheduler(),
        fc.array(action, { minLength: 1, maxLength: 8 }),
        fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
        async (scheduler, actions, successes) => {
          const live = new Set<AbortSignal>()
          let last = ""
          const recorded: string[] = []
          const app = f.actor(search, {
            clock: virtualClock(),
            onOutput: ({ query }) => recorded.push(query),
            tasks: {
              fetch(query, { signal }) {
                live.add(signal)
                signal.addEventListener("abort", () => live.delete(signal))
                const reply = successes.pop()
                  ? Promise.resolve([query + "!"])
                  : Promise.reject(Error("offline"))
                return scheduler.schedule(reply, query).finally(() => live.delete(signal))
              },
            },
          })
          app.subscribe(({ state, data }: f.StateOf<typeof search>) => {
            if (state === "idle") return
            expect(data.query).toBe(last)
            if (state === "ready") expect(data.hits).toEqual([last + "!"])
          })
          scheduler.scheduleSequence(
            actions.map((next) => async () => {
              if (next === "cancel") return void app.attempt("cancel")
              if (next === "retry") return void app.attempt("retry")
              if (app.can("search", { query: next.search })) last = next.search
              app.attempt("search", { query: next.search })
              // A new search has replaced the request of the one before it.
              await Promise.resolve()
              expect(live.size).toBeLessThanOrEqual(1)
            }),
          )
          await scheduler.waitIdle()
          expect(app.get().state).not.toBe("loading")
          if (app.get().state === "ready") expect(recorded.at(-1)).toBe(last)
          app.stop()
          expect(live.size).toBe(0)
        },
      ),
      runs(200),
    )
  },
  limit,
)

const fate = fc.constantFrom("saved", "saved, reply lost", "unavailable", "unreachable")
type Fate = typeof fate extends fc.Arbitrary<infer A> ? A : never

it(
  "auto-save ends with the last edit on the server, through failures and reloads",
  async () => {
    const step = fc.oneof(
      { weight: 3, arbitrary: fc.constant("edit" as const) },
      { weight: 2, arbitrary: fc.record({ wait: fc.constantFrom(500, 1_500) }) },
      fc.constantFrom("reply" as const, "retry" as const, "reload" as const),
    )
    let run = 0
    await fc.assert(
      fc.property(
        fc.array(step, { maxLength: 12 }),
        fc.array(fate, { maxLength: 4 }),
        async (steps, fates) => {
          const left: Fate[] = [...fates]
          const received: number[] = []
          let stored = 0
          let writing = 0
          let overlaps = 0
          const url = `${origin}/drafts/${++run}`
          server.resetHandlers()
          server.use(
            http.put(url, async ({ request }) => {
              if (++writing > 1) overlaps++
              const edit = Number(await request.text())
              const next = left.shift() ?? "saved"
              writing--
              received.push(edit)
              if (next.startsWith("saved")) stored = edit
              if (next === "unavailable") return new HttpResponse(null, { status: 503 })
              return next === "saved"
                ? new HttpResponse(null, { status: 204 })
                : HttpResponse.error()
            }),
          )
          const codec = snapshot(drafts)
          const open = (initial?: f.StateOf<typeof drafts>) => {
            const clock = virtualClock()
            const app = f.actor(drafts, {
              clock,
              ...(initial && { initial }),
              tasks: {
                async save(body, { signal }) {
                  const response = await fetch(url, { method: "PUT", body, signal })
                  if (!response.ok) throw new Error(`HTTP ${response.status}`)
                },
              },
            })
            return { app, clock }
          }
          let page = open()
          const settled = async () => {
            if (page.app.get().state === "saving") await waitFor(page.app, ["saved", "failed"])
          }
          let edits = 0
          for (const next of steps) {
            if (next === "edit") page.app.attempt("edit", { draft: String(++edits) })
            else if (next === "retry") page.app.attempt("retry")
            else if (next === "reply") await settled()
            else if (next === "reload") {
              const saved = codec.save(page.app.get())
              if (saved.status !== "ok") throw new Error(saved.status)
              page.app.stop()
              const restored = codec.restore(saved.value)
              if (restored.status !== "ok") throw new Error(restored.status)
              page = open(restored.value)
            } else page.clock.advance(next.wait)
          }
          // The user stops typing and retries until the page says that it saved.
          while (!["idle", "saved"].includes(page.app.get().state)) {
            page.clock.advance(1_500)
            await settled()
            page.app.attempt("retry")
          }
          page.app.stop()
          expect(stored).toBe(edits)
          // An older edit never lands on top of a newer one.
          expect(received).toEqual(received.toSorted((a, b) => a - b))
          expect(overlaps).toBe(0)
        },
      ),
      runs(60),
    )
  },
  limit,
)
