// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react"
import { HttpResponse } from "msw/http"
import {
  StrictMode,
  Suspense,
  use,
  useActionState,
  useEffect,
  useEffectEvent,
  useOptimistic,
  useState,
  useTransition,
  type ReactNode,
} from "react"
import { afterEach, describe, expect, it } from "vitest"
import { z } from "zod"

import { post } from "../examples/post-form.js"
import * as f from "../src/index.js"
import { asyncPersister, snapshot } from "../src/persist.js"
import { useMachine } from "../src/react.js"
import { endpoint, network } from "./network/server.js"

network()
afterEach(cleanup)

async function send(path: string, body: string, signal: AbortSignal) {
  const response = await fetch(path, { method: "POST", body, signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

/** React only resumes an update that suspends in `act` if the caller awaits it. */
const open = (page: ReactNode) => act(async () => render(page))

const likes = f.data<{ likes: number }>
const photo = f.machine(
  { state: "idle", data: { likes: 3 } },
  {
    idle: f.on(likes, { like: f.to("saving", (data) => data) }),
    saving: f.on(likes, {
      save: f.task(f.data<number>, {
        done: f.to("idle", (_, count) => ({ likes: count })),
        fail: f.to("idle", (data) => data),
      }),
    }),
  },
)

// React 18 has none of these.
describe.skipIf(!use)("React 19", () => {
  it("a form action stays pending until its task settles, and reports a refusal", async () => {
    const posts = endpoint("post", "/posts")
    function Post() {
      const view = useMachine(post, {
        tasks: { save: async (title, { signal }) => void (await send("/posts", title, signal)) },
      })
      const [message, publish, pending] = useActionState(async (_: string, form: FormData) => {
        if (view.state !== "draft") return ""
        view.send.edit({ title: form.get("title") as string })
        const result = await view.send.submit().tasks.save
        return result.match({
          done: () => "Published",
          refused: ({ reason }) => reason.issues[0]!.message,
          otherwise: ({ status }) => status,
        })
      }, "")
      return (
        <>
          <form action={publish}>
            <input name="title" aria-label="Title" />
            <button disabled={pending}>Publish</button>
          </form>
          <output>{pending ? "Publishing…" : message}</output>
        </>
      )
    }
    const page = render(<Post />, { wrapper: StrictMode })
    const status = () => page.getByRole("status").textContent
    const publish = (title: string) => {
      fireEvent.change(page.getByRole("textbox", { name: "Title" }), { target: { value: title } })
      fireEvent.click(page.getByRole("button", { name: "Publish" }))
    }
    publish(" ")
    await waitFor(() => expect(status()).toBe("Add a title"))
    publish("Field notes")
    const refused = await posts.call(0)
    expect(refused.text).toBe("Field notes")
    expect(status()).toBe("Publishing…")
    refused.reply(new HttpResponse(null, { status: 503 }))
    await waitFor(() => expect(status()).toBe("failed"))
    publish("Field notes")
    const saved = await posts.call(1)
    saved.reply(HttpResponse.json({}))
    await waitFor(() => expect(status()).toBe("Published"))
    expect(posts.calls).toHaveLength(2)
  })

  it.each([
    ["the count from the server", () => HttpResponse.json(5), "5 likes"],
    ["the old count", () => new HttpResponse(null, { status: 503 }), "3 likes"],
  ])("an optimistic like gives way to %s", async (_, response, settled) => {
    const requests = endpoint("post", "/likes")
    function Photo() {
      const view = useMachine(photo, {
        tasks: { save: async (_, { signal }) => send("/likes", "", signal) },
      })
      const [count, show] = useOptimistic(view.data.likes)
      const [pending, start] = useTransition()
      const { like } = view.send
      const click = () =>
        start(async () => {
          if (!like) return
          show(view.data.likes + 1)
          await like().tasks.save
        })
      return (
        <button onClick={click} aria-busy={pending}>
          {count} likes
        </button>
      )
    }
    const page = render(<Photo />, { wrapper: StrictMode })
    const button = page.getByRole("button")
    fireEvent.click(button)
    await waitFor(() => expect(button.textContent).toBe("4 likes"))
    const request = await requests.call(0)
    expect(button.textContent).toBe("4 likes")
    request.reply(response())
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("false"))
    expect(button.textContent).toBe(settled)
  })

  it("keeps the old screen and its work until the next one is ready", async () => {
    const work: { id: string; signal: AbortSignal }[] = []
    const viewer = f.machine(
      { state: "open", data: 0 },
      {
        open: f.on(f.data<number>, {
          zoom: f.stay((n) => n + 1),
          follow: f.task({ key: () => "visit", done: "closed", fail: "closed" }),
        }),
        closed: {},
      },
    )
    const titles = new Map<string, PromiseWithResolvers<string>>()
    const title = (id: string) => {
      const found = titles.get(id) ?? Promise.withResolvers<string>()
      titles.set(id, found)
      return found
    }
    function Document({ id }: { id: string }) {
      const view = useMachine(viewer, {
        key: id,
        tasks: {
          follow: (_, { signal }) => {
            work.push({ id, signal })
            return new Promise<never>(() => {})
          },
        },
      })
      return (
        <button onClick={() => view.send.zoom?.()}>
          {use(title(id).promise)} at {view.data}
        </button>
      )
    }
    function Library() {
      const [id, show] = useState("a")
      const [pending, start] = useTransition()
      return (
        <Suspense fallback={<p>Loading…</p>}>
          <Document id={id} />
          <button onClick={() => start(() => show("b"))}>Next</button>
          <output>{pending ? "Opening…" : ""}</output>
        </Suspense>
      )
    }
    const page = await open(<Library />)
    expect(page.getByText("Loading…")).toBeDefined()
    expect(work).toEqual([])
    const click = async (name: string) => {
      const button = await page.findByRole("button", { name })
      await act(async () => fireEvent.click(button))
    }
    title("a").resolve("Atlas")
    await click("Atlas at 0")
    expect(work.map(({ id }) => id)).toEqual(["a"])

    await click("Next")
    expect(page.getByRole("status").textContent).toBe("Opening…")
    await click("Atlas at 1")
    expect(page.getByRole("button", { name: "Atlas at 2" })).toBeDefined()
    expect(work.map(({ id }) => id)).toEqual(["a"])
    expect(work[0]!.signal.aborted).toBe(false)

    title("b").resolve("Bestiary")
    await page.findByRole("button", { name: "Bestiary at 0" })
    await waitFor(() => expect(work.map(({ id }) => id)).toEqual(["a", "b"]))
    await waitFor(() => expect(work[0]!.signal.aborted).toBe(true))
    expect(work[1]!.signal.aborted).toBe(false)
  })

  it("opens a stored draft with use, and stores the next edit", async () => {
    const entries = new Map<string, string>()
    const notes = f.machine(
      { state: "editing", data: "" },
      { editing: f.on(f.schema(z.string()), { type: f.stay() }) },
    )
    const store = asyncPersister(
      {
        getItem: async (key) => entries.get(key) ?? null,
        setItem: async (key, value) => void entries.set(key, value),
      },
      snapshot(notes),
    )
    function Note({ loaded }: { loaded: ReturnType<typeof store.load> }) {
      const stored = use(loaded)
      const view = useMachine(notes, {
        initial: stored.status === "ok" ? stored.value : undefined,
        persist: store.bind("note"),
      })
      return (
        <input
          aria-label="Note"
          value={view.data}
          onChange={(event) => view.send.type(event.currentTarget.value)}
        />
      )
    }
    const visit = () => {
      const loaded = store.load("note")
      return open(
        <StrictMode>
          <Suspense fallback="Loading…">
            <Note loaded={loaded} />
          </Suspense>
        </StrictMode>,
      )
    }
    const first = await visit()
    const box = await first.findByRole("textbox", { name: "Note" })
    expect(box).toHaveProperty("value", "")
    fireEvent.change(box, { target: { value: "Buy film" } })
    first.unmount()
    await waitFor(() => expect(entries.get("note")).toContain("Buy film"))
    const second = await visit()
    const restored = await second.findByRole("textbox", { name: "Note" })
    expect(restored).toHaveProperty("value", "Buy film")
  })

  // React 19.2 added effect events.
  it.skipIf(!useEffectEvent)("an effect event sends through the view on screen", () => {
    const player = f.machine("paused", {
      paused: { toggle: "playing" },
      playing: { toggle: "paused" },
    })
    let listens = 0
    function Player() {
      const view = useMachine(player)
      const press = useEffectEvent(() => view.send.toggle())
      useEffect(() => {
        listens++
        const listener = () => void press()
        window.addEventListener("keydown", listener)
        return () => window.removeEventListener("keydown", listener)
      }, [])
      return <output>{view.state}</output>
    }
    const page = render(<Player />)
    for (const state of ["playing", "paused", "playing"]) {
      fireEvent.keyDown(window, { key: " " })
      expect(page.getByRole("status").textContent).toBe(state)
    }
    expect(listens).toBe(1)
  })
})
