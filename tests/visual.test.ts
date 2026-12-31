// @vitest-environment happy-dom
// @vitest-environment-options { "url": "http://localhost:5173/" }
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { fireEvent, waitFor, within } from "@testing-library/dom"
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest"

import { autoSave } from "../examples/auto-save.js"
import { checkout, openCheckout } from "../examples/checkout.js"
import { player } from "../examples/overlay.js"
import { watch } from "../src/activities.js"
import { child, group, join as all, parallel } from "../src/compose.js"
import * as f from "../src/index.js"
import { record, type Recording } from "../src/inspect.js"
import { inspect } from "../src/visual/index.js"
import { workshop } from "./project.js"

let close = () => {}
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})
afterEach(() => {
  close()
  vi.unstubAllEnvs()
})
/** Open the inspector and look at it as a person or a screen reader does. */
const open = ((target: object, options: { recording: Recording }) => {
  close = inspect(target, options).close
}) as typeof inspect
const page = () => within(document.querySelector("fsm-visual")!.shadowRoot!.querySelector("div")!)
const details = () => within(page().getByRole("complementary", { name: "Details" }))
const form = () => within(page().getByRole("region", { name: "Edit" }))
const changes = () => within(page().getByRole("complementary", { name: "Changes" }))
const values = () => within(page().getByRole("region", { name: "Data" }))
const button = (name: string | RegExp) => page().getByRole("button", { name })
const active = () =>
  page()
    .getByRole("button", { name: /^State .*, active/ })
    .getAttribute("aria-label")
const steps = () => page().getAllByRole("option")

function start() {
  const app = openCheckout()
  onTestFinished(app.subscribe(() => {}))
  onTestFinished(() => app.stop())
  return app
}

test("a running actor shows its state, what it waits for, and each step as it happens", async () => {
  const app = start()
  open(app)
  expect(active()).toBe("State review, active")
  expect(details().getByText(/^child, in asking/)).toBeTruthy()

  app.attempt("cancel")
  await waitFor(() => expect(active()).toBe("State closed, active"))
  expect(steps().at(-1)!.textContent).toContain("cancelreview → closed")
  expect(steps().at(-1)!.getAttribute("aria-selected")).toBe("true")
})

test("an event that did nothing says why, and how to reach a state that takes it", () => {
  const app = start()
  app.attempt("retry")
  open(app)
  expect(details().getByText("Ignored: review does not take retry.")).toBeTruthy()
  expect(details().getByText(/closed takes it/)).toBeTruthy()
  expect(details().getByText("Shortest way there: approval.done.denied → closed.")).toBeTruthy()
})

test("a timer that did not start names its guard", () => {
  const app = f.actor(
    f.machine(
      { state: "paying", data: { retries: 1 } },
      {
        paying: f.on(f.data<{ retries: number }>, {
          timeout: f.after(8000, { when: ({ retries }) => retries === 0, next: "expired" }),
        }),
        expired: {},
      },
    ),
  )
  onTestFinished(() => app.stop())
  open(app)
  expect(details().getByText(/its when is false: .*retries === 0/)).toBeTruthy()
})

test("the arrow keys walk back through the past, and the app stays where it is", async () => {
  const app = start()
  app.attempt("cancel")
  app.attempt("retry")
  open(app)
  const list = page().getByRole("listbox", { name: "Steps" })
  const chosen = () => page().getByRole("option", { selected: true })
  fireEvent.keyDown(list, { key: "ArrowUp" })
  // The new child starts after the step that asks for it.
  while (!chosen().textContent.includes("cancel")) fireEvent.keyDown(list, { key: "ArrowUp" })
  expect(list.getAttribute("aria-activedescendant")).toBe(chosen().id)
  expect(active()).toBe("State closed, active")
  expect(details().getByRole("heading", { name: "After this step" })).toBeTruthy()

  fireEvent.keyDown(list, { key: "Home" })
  expect(active()).toBe("State review, active")
  expect(app.get().state).toBe("review")

  // A new step does not pull the reader out of the past.
  app.attempt("cancel")
  await waitFor(() => expect(steps().at(-1)!.textContent).toContain("cancel"))
  expect(active()).toBe("State review, active")
  fireEvent.click(button("Live"))
  expect(active()).toBe("State closed, active")
})

test("the arrow keys walk the diagram, and Enter tells what an event would do now", () => {
  open(start())
  const review = button("State review, active")
  expect(
    page()
      .getAllByRole("button", { name: /^State / })
      .map((node) => node.getAttribute("tabindex")),
  ).toEqual(["0", "-1", "-1"])
  review.focus()
  const root = document.querySelector("fsm-visual")!.shadowRoot!
  const press = (key: string) => fireEvent.keyDown(root.activeElement!, { key })
  while (!root.activeElement!.getAttribute("aria-label")!.startsWith("cancel")) press("ArrowDown")
  expect(root.activeElement!.getAttribute("aria-label")).toBe("cancel, leads to closed")
  press("Enter")
  expect(
    details().getByText(/^"cancel" would be accepted: review → closed, stops approval\.$/),
  ).toBeTruthy()
  press("ArrowRight")
  expect(root.activeElement!.getAttribute("aria-label")).toBe("State closed")
})

test("keys and clicks in the inspector never reach the app", () => {
  open(start())
  const heard = vi.fn()
  for (const type of ["keydown", "click", "pointerdown"]) {
    addEventListener(type, heard)
    onTestFinished(() => removeEventListener(type, heard))
  }
  fireEvent.click(button("Live"))
  fireEvent.keyDown(page().getByRole("listbox"), { key: "ArrowUp" })
  fireEvent.pointerDown(button("State closed"))
  expect(heard).not.toHaveBeenCalled()
})

test("several actors are listed, and one that stops stays readable", async () => {
  const [first, second] = [start(), f.actor(player)]
  onTestFinished(second.subscribe(() => {}))
  open(first)
  const actors = within(page().getByRole("navigation", { name: "Actors" }))
  expect(actors.getByRole("button", { current: true }).textContent).toBe("checkoutreview")
  fireEvent.click(actors.getByRole("button", { name: /^overlay/ }))
  expect(page().getByRole("group", { name: /region playback/ })).toBeTruthy()
  expect(page().getByRole("button", { name: "State paused, active" })).toBeTruthy()
  expect(page().getByRole("button", { name: "State pinned, active" })).toBeTruthy()

  second.attempt("play")
  await waitFor(() =>
    expect(page().getByRole("button", { name: "State playing, active" })).toBeTruthy(),
  )
  second.stop()
  await waitFor(() =>
    expect(actors.getByRole("button", { current: true }).textContent).toMatch(/stopped$/),
  )
  expect(details().getByText("It drops every event, because it stopped.")).toBeTruthy()
  expect(steps().at(-1)!.textContent).toContain("stops in on")
})

test("hundreds of steps open a page at a time", () => {
  const app = f.actor(
    f.machine(
      { state: "on", data: 0 },
      { on: f.on(f.data<number>, { add: f.stay((n) => n + 1) }) },
    ),
  )
  onTestFinished(() => app.stop())
  open(app)
  for (let i = 0; i < 600; i++) app.attempt("add")
  fireEvent.click(button("Live"))
  expect(steps()).toHaveLength(100)
  fireEvent.click(button(/earlier steps$/))
  expect(steps()).toHaveLength(200)
  fireEvent.click(steps()[0]!)
  expect(details().getByText(/^on 401 for /)).toBeTruthy()
})

test("data opens part by part: circular, large, and secret or computed only on request", () => {
  const ran = vi.fn(() => "computed")
  const data: Record<string, unknown> = {
    user: { password: "hunter2", name: "Ada" },
    rows: Array.from({ length: 3000 }, (_, i) => i),
    get total() {
      return ran()
    },
  }
  data["self"] = data
  const app = f.actor(
    f.machine(
      { state: "idle", data },
      {
        idle: f.on(f.data<Record<string, unknown>>, {
          login: f.stay((_: object, { token }: { token: string }) =>
            f.refuse(token ? "busy" : "empty"),
          ),
        }),
      },
    ),
  )
  onTestFinished(() => app.stop())
  app.attempt("login", { token: "abc-123" })
  open(app)
  const whole = () =>
    document.querySelector("fsm-visual")!.shadowRoot!.querySelector("div")!.textContent
  expect(whole()).not.toMatch(/hunter2|abc-123/)

  fireEvent.click(button(/^user:/))
  expect(values().getByText('"Ada"')).toBeTruthy()
  fireEvent.click(button("show hidden value"))
  expect(values().getByText('"hunter2"')).toBeTruthy()

  expect(ran).not.toHaveBeenCalled()
  fireEvent.click(button("run getter"))
  expect(values().getByText('"computed"')).toBeTruthy()

  fireEvent.click(button(/^self:/))
  expect(page().getAllByRole("button", { name: /^self:/ })).toHaveLength(2)
  fireEvent.click(page().getAllByRole("button", { name: /^rows:/ })[0]!)
  expect(button("2950 more")).toBeTruthy()
})

/** What a production page sends to its developer. */
function reported(): Recording {
  vi.stubEnv("NODE_ENV", "production")
  const app = openCheckout()
  const tape = record(app)
  app.attempt("cancel")
  app.attempt("cancel")
  const recording = JSON.parse(JSON.stringify(tape)) as Recording
  app.stop()
  vi.unstubAllEnvs()
  return recording
}

test("a recording from production opens like an actor", () => {
  open(checkout, { recording: reported() })
  expect(page().getByRole("heading", { level: 1 }).textContent).toContain("Recording")
  expect(active()).toBe("State closed, active")
  expect(details().getByText("Ignored: closed does not take cancel.")).toBeTruthy()
  fireEvent.click(button("Step back"))
  expect(
    steps().find((step) => step.getAttribute("aria-selected") === "true")!.textContent,
  ).toContain("review → closed")
})

test("a recording file opens from the panel, and any other file says why it does not", async () => {
  open(start())
  const pick = (name: string, text: string) => {
    fireEvent.click(button("Open recording"))
    const input = document
      .querySelector("fsm-visual")!
      .shadowRoot!.querySelector("input[type=file]")!
    fireEvent.change(input, { target: { files: [new File([text], name)] } })
  }
  pick("notes.json", "{}")
  await waitFor(() =>
    expect(page().getByRole("alert").textContent).toBe(
      "notes.json did not open. Expected a recording from record(app), or its JSON",
    ),
  )
  pick("customer.json", JSON.stringify(reported()))
  await waitFor(() =>
    expect(page().getByRole("heading", { level: 1 }).textContent).toContain("customer.json"),
  )
  expect(page().queryByRole("alert")).toBeNull()
  expect(active()).toBe("State closed, active")
})

test("a recording that the machine no longer repeats says where it differs", () => {
  const recording = reported()
  open(f.machine("review", { review: { cancel: "gone" }, gone: {} }), {
    recording: { ...recording, start: { state: "review" } as never },
  })
  expect(page().getByRole("alert").textContent).toMatch(
    /does something else at step 1 of the recording/,
  )
})

test("the past stays in the page: nothing is sent, and only the size of the panel is stored", () => {
  const sent = vi.spyOn(globalThis, "fetch")
  onTestFinished(() => sent.mockRestore())
  const app = start()
  open(app)
  app.attempt("cancel")
  fireEvent.keyDown(page().getByRole("separator"), { key: "ArrowUp" })
  expect(page().getByRole("separator").getAttribute("aria-valuenow")).toBe("60")
  expect(sent).not.toHaveBeenCalled()
  expect({ ...localStorage }).toEqual({ "fsm-visual": '{"folded":false,"height":60}' })
})

test("hiding it leaves one button, closing it leaves nothing", () => {
  open(start())
  fireEvent.click(button("Hide"))
  expect(page().getAllByRole("button")).toHaveLength(1)
  fireEvent.click(button(/^Inspect \d+ machine/))
  expect(button("Hide")).toBeTruthy()
  close()
  expect(document.querySelector("fsm-visual")).toBeNull()
})

/** Open the editor on a copy of an example. */
async function edit(file: string, app: object = start()) {
  const shop = await workshop([file])
  open(app, { port: shop.port })
  fireEvent.click(button("Edit"))
  await waitFor(() => expect(changes().getByRole("link", { name: /examples/ })).toBeTruthy())
  return { ...shop, before: shop.read(file) }
}
const settled = () =>
  waitFor(() =>
    expect(changes().getByRole("button", { name: /^Save/ })).toHaveProperty("disabled", false),
  )

test("editing without the tool says how to start it", async () => {
  const offline = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"))
  onTestFinished(() => offline.mockRestore())
  open(start(), { port: 1 })
  fireEvent.click(button("Edit"))
  await waitFor(() =>
    expect(form().getByText("npx -p @understudy-build/fsm fsm-visual --port 1")).toBeTruthy(),
  )
  expect(form().getByRole("button", { name: "Connect" })).toBeTruthy()
  expect(offline).toHaveBeenCalledWith(
    "http://127.0.0.1:1/",
    expect.objectContaining({ method: "POST" }),
  )
})

test("the editor opens on the current state, and says where the changes will go", async () => {
  await edit("checkout.ts")
  expect(form().getByRole("heading", { name: "State review" })).toBeTruthy()
  expect(form().getByText(/^Click a state or an event in the diagram/)).toBeTruthy()
  expect(changes().getByText(/^None yet\. .* until you save it to checkout\.ts\.$/)).toBeTruthy()
  // Its events are a click away, without the diagram.
  fireEvent.click(form().getByRole("button", { name: "cancel → closed" }))
  expect(form().getByRole("heading", { name: "Event cancel in review" })).toBeTruthy()
  expect(button(/^cancel, leads to closed/).getAttribute("aria-pressed")).toBe("true")
})

test("an edit in the diagram changes the source, once it is saved", async () => {
  const shop = await edit("checkout.ts")
  const line =
    shop.before.split("\n").findIndex((line) => line.startsWith("export const checkout")) + 1
  expect(changes().getByRole("link").getAttribute("href")).toBe(
    `vscode://file${shop.root}/examples/checkout.ts:${line}`,
  )
  fireEvent.click(button(/^cancel, leads to closed/))
  fireEvent.change(form().getByRole("combobox", { name: "Leads to" }), {
    target: { value: "paid" },
  })
  await waitFor(() => expect(button(/^cancel, leads to paid/)).toBeTruthy())
  expect(changes().getByText("cancel in review leads to paid instead of closed")).toBeTruthy()
  // The event now needs an amount, which the compiler knows.
  await waitFor(() => expect(changes().getByRole("heading", { name: "1 not saved" })).toBeTruthy())
  expect(shop.read("checkout.ts")).toBe(shop.before)

  await settled()
  fireEvent.click(changes().getByRole("button", { name: /^Save/ }))
  await waitFor(() =>
    expect(
      changes().getByText("Saved examples/checkout.ts. Reload the page to run it."),
    ).toBeTruthy(),
  )
  expect(changes().getByRole("button", { name: "Reload page" })).toBeTruthy()
  expect(shop.read("checkout.ts")).toBe(shop.before.replace('cancel: "closed"', 'cancel: "paid"'))
})

test("a page that reloads after a save comes back to the editor", async () => {
  const app = start()
  const shop = await edit("checkout.ts", app)
  fireEvent.click(button(/^cancel, leads to closed/))
  fireEvent.click(form().getByRole("button", { name: "Delete event" }))
  await settled()
  fireEvent.click(changes().getByRole("button", { name: /^Save/ }))
  await waitFor(() => expect(changes().getByText(/^Saved/)).toBeTruthy())

  // This process keeps its machine, so give the file back what a reload would have loaded.
  writeFileSync(join(shop.root, "examples/checkout.ts"), shop.before)
  close()
  open(app, { port: shop.port })
  await waitFor(() =>
    expect(changes().getByText("The page reloaded, and now runs this file.")).toBeTruthy(),
  )
})

test("an event can lead to a state that it creates", async () => {
  const shop = await edit("checkout.ts")
  const add = () => within(form().getByRole("form", { name: "Add an event to review" }))
  expect(add().queryByRole("textbox", { name: "Name of the new state" })).toBeNull()
  fireEvent.change(add().getByRole("combobox", { name: "Leads to" }), { target: { value: "" } })
  fireEvent.input(add().getByRole("textbox", { name: "Event" }), { target: { value: "hold" } })
  fireEvent.input(add().getByRole("textbox", { name: "Name of the new state" }), {
    target: { value: "held" },
  })
  fireEvent.submit(add().getByRole("button", { name: "Add event" }).closest("form")!)
  await waitFor(() => expect(button("State held")).toBeTruthy())
  // The new state is next to work on.
  expect(form().getByRole("heading", { name: "State held" })).toBeTruthy()
  expect(changes().getByText("hold in review leads to held, a new state")).toBeTruthy()
  expect(shop.read("checkout.ts")).toBe(shop.before)
})

test("deleting a state that others target shows the problem on the event, and can be undone", async () => {
  const shop = await edit("checkout.ts")
  fireEvent.click(button("State closed"))
  fireEvent.click(form().getByRole("button", { name: "Delete state" }))

  await waitFor(() => expect(changes().getByRole("heading", { name: "2 problems" })).toBeTruthy())
  expect(changes().getByText("Unknown destination 'closed' at review.cancel")).toBeTruthy()
  const broken = button(
    /^cancel, leads to closed, which does not exist, problem: Unknown destination/,
  )
  fireEvent.click(changes().getByRole("button", { name: "review, cancel" }))
  expect(broken.getAttribute("aria-pressed")).toBe("true")

  fireEvent.click(changes().getByRole("button", { name: "Undo" }))
  await waitFor(() => expect(button("State closed")).toBeTruthy())
  expect(changes().queryByRole("heading", { name: /problem/ })).toBeNull()
  expect(shop.read("checkout.ts")).toBe(shop.before)
})

test("hiding the panel or leaving Edit keeps the edits that are not saved yet", async () => {
  await edit("checkout.ts")
  fireEvent.click(button("State paid"))
  fireEvent.click(form().getByRole("button", { name: "Delete state" }))
  fireEvent.click(button("Hide"))
  fireEvent.click(button(/^Inspect \d+ machine/))
  await waitFor(() => expect(page().queryByRole("button", { name: /^State paid/ })).toBeNull())
  fireEvent.click(button("Inspect"))
  expect(button("State paid")).toBeTruthy()
  fireEvent.click(button("Edit"))
  expect(changes().getByRole("heading", { name: "1 not saved" })).toBeTruthy()
  await settled()
})

test("a value that throws does not take the panel away", () => {
  let broken = true
  const data = new Proxy(
    { name: "Ada" },
    {
      getPrototypeOf(target) {
        if (broken) throw new Error("no prototype for you")
        return Reflect.getPrototypeOf(target)
      },
    },
  )
  const app = f.actor(
    f.machine(
      { state: "idle", data },
      { idle: f.on(f.data<{ name: string }>, { go: "gone" }), gone: {} },
    ),
  )
  onTestFinished(() => app.stop())
  open(app)
  expect(page().getByRole("alert").textContent).toMatch(/no prototype for you/)
  broken = false
  fireEvent.click(button("Try again"))
  expect(values().getByText('"Ada"')).toBeTruthy()
})

test("a secret that was shown for one actor stays hidden for the next", () => {
  const model = f.machine({ state: "in", data: { token: "" } }, { in: f.data<{ token: string }> })
  const [first, second] = ["abc-1", "abc-2"].map((token) =>
    f.actor(model, { initial: { state: "in", data: { token } } }),
  ) as [f.ActorOf<typeof model>, f.ActorOf<typeof model>]
  onTestFinished(() => first.stop())
  onTestFinished(() => second.stop())
  open(first)
  fireEvent.click(button("show hidden value"))
  expect(values().getByText('"abc-1"')).toBeTruthy()
  const actors = within(page().getByRole("navigation", { name: "Actors" }))
  const other = actors
    .getAllByRole("button", { name: /visual\.test.*in$/ })
    .find((node) => !node.hasAttribute("aria-current"))!
  fireEvent.click(other)
  expect(button("show hidden value")).toBeTruthy()
  expect(values().queryByText('"abc-2"')).toBeNull()
})

test("a machine with regions says why its events are read only", async () => {
  const app = f.actor(player)
  onTestFinished(() => app.stop())
  await edit("overlay.ts", app)
  expect(form().getByRole("heading", { name: "State on" })).toBeTruthy()
  expect(
    form().getByText("Read only. Its events belong to the machines of its regions."),
  ).toBeTruthy()
})

test("a production actor shows its steps from then on, without a diagram", async () => {
  vi.stubEnv("NODE_ENV", "production")
  const app = openCheckout()
  onTestFinished(() => app.stop())
  open(app)
  app.attempt("cancel")
  await waitFor(() => expect(steps().at(-1)!.textContent).toContain("review → closed"))
  expect(page().getByText(/The diagram needs a development build/)).toBeTruthy()
})

const events = () => within(page().getByRole("region", { name: "Send an event" }))
const send = (name: string | RegExp) => fireEvent.click(events().getByRole("button", { name }))

test("a simulation tries events on a copy, children included, and the app stays where it is", () => {
  const app = start()
  open(app)
  fireEvent.click(button("Simulate"))
  expect(details().getByText(/^A copy: your app stays where it is/)).toBeTruthy()
  send(/^Send approval › reject, leads to denied/)
  expect(active()).toBe("State closed, active")
  expect(details().getByText("Accepted: review → closed.")).toBeTruthy()
  // Events in the diagram are pressed the same way.
  fireEvent.click(button(/^retry, leads to review/))
  expect(active()).toBe("State review, active")
  fireEvent.click(button(/^cancel, leads to closed/))
  expect(active()).toBe("State closed, active")
  expect(app.get().state).toBe("review")

  fireEvent.click(button("Inspect"))
  expect(active()).toBe("State review, active")
  const actors = within(page().getByRole("navigation", { name: "Actors" }))
  expect(actors.getAllByRole("button", { name: /^checkout.*(review|closed)$/ })).toHaveLength(1)
})

test("a simulated event that the state does not take says why", () => {
  open(start())
  fireEvent.click(button("Simulate"))
  fireEvent.click(button(/^retry, leads to review/))
  expect(active()).toBe("State review, active")
  expect(steps().at(-1)!.textContent).toContain("retry")
  expect(details().getByText("Ignored: review does not take retry.")).toBeTruthy()
})

test("a simulation starts at the step on screen, and going back starts another branch", () => {
  const app = start()
  app.attempt("cancel")
  open(app)
  fireEvent.click(steps()[0]!)
  fireEvent.click(button("Simulate"))
  expect(active()).toBe("State review, active")
  send(/^Send cancel/)
  fireEvent.click(button("Step back"))
  while (active() !== "State review, active") fireEvent.click(button("Step back"))
  send(/^Send approval › approve/)
  expect(active()).toBe("State paid, active")

  const branch = page().getByRole("combobox", { name: "Branch" }) as HTMLSelectElement
  expect([...branch.options].map(({ text }) => text)).toEqual(["Main", "2: approve"])
  fireEvent.change(branch, { target: { selectedIndex: 0 } })
  expect(active()).toBe("State closed, active")
  fireEvent.click(button("Reset"))
  expect(active()).toBe("State review, active")
  expect(page().queryByRole("combobox", { name: "Branch" })).toBeNull()
})

test("a simulated event carries the JSON that the reader writes", () => {
  open(start())
  fireEvent.click(button("Simulate"))
  fireEvent.click(events().getByRole("button", { name: "Data of approve" }))
  const json = events().getByRole("textbox", { name: "JSON for approve" })
  fireEvent.input(json, { target: { value: "{ amount" } })
  send(/^Send approval › approve/)
  expect(page().getByRole("alert").textContent).toMatch(/^The data of approve is not JSON/)
  expect(active()).toBe("State review, active")

  fireEvent.input(json, { target: { value: '{ "amount": 42 }' } })
  send(/^Send approval › approve/)
  expect(active()).toBe("State paid, active")
  expect(values().getByText("42")).toBeTruthy()
})

test("a simulation answers for the services, and fires a timer when it is pressed", () => {
  const save = vi.fn(async () => {})
  const app = autoSave(save)
  onTestFinished(app.subscribe(() => {}))
  onTestFinished(() => app.stop())
  app.attempt("edit", { draft: "one" })
  open(app)
  fireEvent.click(button("Simulate"))
  // The last edit gives the data of the next one.
  expect(events().getByText('edit { draft: "one" }')).toBeTruthy()
  send(/^Send debounce/)
  expect(active()).toBe("State saving, active")
  send(/^Send save\.fail, leads to failed/)
  expect(active()).toBe("State failed, active")
  send(/^Send retry/)
  send(/^Send save\.done/)
  expect(active()).toBe("State saved, active")
  expect(save).not.toHaveBeenCalled()
  expect(app.get().state).toBe("editing")
})

test("regions hear a simulated event together", () => {
  const app = f.actor(player)
  onTestFinished(() => app.stop())
  open(app)
  fireEvent.click(button("Simulate"))
  send(/^Send play,/)
  expect(button("State playing, active")).toBeTruthy()
  expect(button("State visible, active")).toBeTruthy()
  expect(app.get().data.playback.state).toBe("paused")
})

test("an event sent after a past step starts what it would have started then", () => {
  const upload = f.machine("sending", { sending: { finish: "sent" }, sent: {} })
  const files = f.machine(
    { state: "on", data: { ids: [1, 2] } },
    {
      on: f.on(f.data<{ ids: readonly number[] }>, {
        more: f.stay(({ ids }) => ({ ids: [...ids, ids.length + 1] })),
        look: f.stay((files) => files),
        close: "off",
        uploads: child(upload).each("ids", { done: { sent: f.stay((files) => files) } }),
      }),
      off: {},
    },
  )
  const app = f.actor(files)
  onTestFinished(() => app.stop())
  app.children.uploads!.get(1)!.attempt("finish")
  app.attempt("look")
  app.attempt("close")
  open(app)
  fireEvent.click(steps().find((step) => step.textContent.includes("look"))!)
  fireEvent.click(button(/^more, /))
  expect(details().getByText("Sent after this step:")).toBeTruthy()
  expect(details().getByText(/^"more" would be accepted: .*, starts uploads\[3\]\.$/)).toBeTruthy()
})

/** What the panel says that an event does, sent after an earlier step. */
function after(step: string, event: string) {
  fireEvent.click(steps().find((item) => item.textContent.includes(step))!)
  fireEvent.click(button(new RegExp(`^${event}, `)))
  return details().getByText(new RegExp(`^"${event}" would be accepted: `)).textContent
}

test("a member of a group's join that finished does not start again after a past step", () => {
  const half = f.machine("open", { open: { finish: "done" }, done: {} })
  const model = f.machine("write", {
    form: group(
      { write: { look: "check" }, check: { edit: f.stay(), leave: "end" } },
      { halves: all({ left: [half, "done"], right: [half, "done"] }, "end") },
    ),
    end: f.discard,
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  app.children.left!.attempt("finish")
  app.attempt("look")
  app.attempt("leave")
  open(app)
  expect(after("look", "edit")).toBe('"edit" would be accepted: stays in check.')
})

test("a finished child whose guard closed starts again after a past step that opens it", () => {
  const job = f.machine("open", { open: { finish: "done" }, done: {} })
  const start = { on: true }
  const model = f.machine(
    { state: "work", data: start },
    {
      work: f.on(f.data<typeof start>, {
        set: f.stay((_, on: boolean) => ({ on })),
        flip: f.stay(({ on }) => ({ on: !on })),
        leave: "end",
        job: child(job, { when: ({ on }) => on, done: { done: f.stay((data) => data) } }),
      }),
      end: f.discard,
    },
  )
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  app.children.job!.attempt("finish")
  app.attempt("set", false)
  app.attempt("leave")
  open(app)
  expect(after("set", "flip")).toMatch(/, starts job\.$/)
})

test("a past step does not start again the children that it started", () => {
  const leaf = f.machine("on", { on: {} })
  const model = f.machine("shut", {
    shut: { enter: "page" },
    page: { leaf: child(leaf), look: f.stay(), leave: "shut" },
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  app.attempt("enter")
  app.attempt("leave")
  open(app)
  expect(after("enter", "look")).toBe('"look" would be accepted: stays in page.')
})

test("a child that failed to start does not run after a past step", () => {
  const leaf = f.machine({ state: "on" }, { on: {} })
  const model = f.machine("shut", {
    shut: { enter: "page" },
    page: { leaf: child(leaf), look: f.stay(), leave: "shut" },
  })
  let ready = false
  const app = f.actor(model, {
    onError() {},
    children: {
      leaf: {
        initial: () => {
          if (!ready) throw new Error("not ready")
          return { state: "on" }
        },
      },
    },
  } as never)
  onTestFinished(() => app.stop())
  app.attempt("enter")
  ready = true
  app.attempt("look")
  app.attempt("leave")
  open(app)
  expect(after("enter", "leave")).toBe('"leave" would be accepted: page → shut.')
  expect(after("enter", "look")).toMatch(/, starts leaf\.$/)
  expect(after("look", "leave")).toMatch(/, stops leaf\.$/)
})

test("looking at a past step does not read the keys of a list that was off", () => {
  const leaf = f.machine("on", { on: {} })
  const model = f.machine("page", {
    page: {
      one: child(leaf),
      many: child(leaf).each(
        (): string[] => {
          throw new Error("No list yet")
        },
        { when: () => false },
      ),
      leave: "end",
    },
    end: {},
  })
  const app = f.actor(model)
  onTestFinished(() => app.stop())
  app.attempt("leave")
  open(app)
  fireEvent.click(steps()[0]!)
  expect(active()).toBe("State page, active")
})

test("a watch that lost one of its items still runs after a past step", () => {
  const files = f.machine(
    { state: "on", data: { ids: ["a"] } },
    {
      on: f.on(f.data<{ ids: readonly string[] }>, {
        more: f.stay(({ ids }) => ({ ids: [...ids, "b"] })),
        less: f.stay(({ ids }) => ({ ids: ids.slice(1) })),
        close: "off",
        progress: watch<number>()("ids", { each: f.stay((files) => files) }),
      }),
      off: {},
    },
  )
  const app = f.actor(files, { watch: { progress: () => {} } })
  onTestFinished(() => app.stop())
  app.attempt("more")
  app.attempt("less")
  app.attempt("close")
  open(app)
  expect(after("less", "close")).toMatch(/, stops progress\.$/)
})

test("a step from before the regions ran can be looked at", () => {
  const lamp = f.machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
  const room = f.machine("shut", {
    shut: { enter: "open" },
    open: parallel({ lamp })({ leave: "shut" }),
  })
  const app = f.actor(room)
  onTestFinished(() => app.stop())
  app.attempt("enter")
  app.attempt("leave")
  open(app)
  fireEvent.click(steps()[0]!)
  expect(button("State shut, active")).toBeTruthy()
  fireEvent.click(steps()[1]!)
  expect(button("State open, active")).toBeTruthy()
})

test("actors of one machine are told apart by a number", () => {
  open(start())
  start()
  fireEvent.click(button("Live"))
  const actors = within(page().getByRole("navigation", { name: "Actors" }))
  expect(
    actors.getAllByRole("button", { name: /^checkout.*review$/ }).map((node) => node.textContent),
  ).toEqual(["checkoutreview", expect.stringMatching(/^checkout \d+review$/)])
})

test("a simulated answer without the data that the machine reads says how to give it", () => {
  const model = f.machine("paying", {
    paying: {
      pay: f.task(f.data<{ type: "paid" } | { type: "refused" }>, {
        by: "type",
        match: { paid: "done", refused: "stuck" },
        fail: "stuck",
      }),
    },
    done: {},
    stuck: f.discard,
  })
  const app = f.actor(model, { tasks: { pay: () => new Promise<never>(() => {}) } })
  onTestFinished(app.subscribe(() => {}))
  onTestFinished(() => app.stop())
  open(app)
  fireEvent.click(button("Simulate"))
  send(/^Send pay\.done, leads to done or stuck/)
  expect(details().getByText(/^It carried no data\. Step back/)).toBeTruthy()

  fireEvent.click(button("Step back"))
  fireEvent.click(events().getByRole("button", { name: "Data of pay.done" }))
  fireEvent.input(events().getByRole("textbox"), { target: { value: '{ "type": "refused" }' } })
  send(/^Send pay\.done/)
  expect(active()).toBe("State stuck, active")
  expect(app.get().state).toBe("paying")
})

test("reset starts a copy at the initial state, from the app or from a simulation", () => {
  const app = start()
  app.children.approval!.attempt("approve", { amount: 42 })
  open(app)
  fireEvent.click(button("Simulate"))
  expect(active()).toBe("State paid, active")
  expect(events().getByText("Nothing leaves this state.")).toBeTruthy()
  fireEvent.click(button("Reset"))
  expect(active()).toBe("State review, active")
  send(/^Send approval › reject/)
  expect(active()).toBe("State closed, active")
  expect(app.get().state).toBe("paid")
  fireEvent.click(button("Inspect"))
  expect(active()).toBe("State paid, active")

  fireEvent.click(button("Reset"))
  expect(active()).toBe("State review, active")
  expect(button("Simulate").getAttribute("aria-pressed")).toBe("true")
  expect(details().getByText(/^A copy: your app stays where it is/)).toBeTruthy()
  expect(app.get().state).toBe("paid")
})
