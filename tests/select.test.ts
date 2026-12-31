import { expect, it } from "vitest"

import { openEditor, editor } from "../examples/editor.js"
import { player } from "../examples/player.js"
import * as f from "../src/index.js"

it("keeps a nested view's identity and visit-bound sends across a later re-entry", () => {
  const app = f.actor(player)
  expect(f.select(app.view, "active")).toBeUndefined()
  app.view.send.play?.()
  const buffering = app.view
  expect(f.select(buffering, "active")).toBe(buffering)
  expect(f.select(buffering, player.groups.active)).toBe(buffering)
  expect(f.select(buffering, "active.playing")).toBeUndefined()

  const first = f.select(buffering, "active.buffering")!
  first.send.ready()
  app.view.send.wait?.()
  expect(first.send.ready().status).toBe("stale")
  expect(f.select(app.view, "active.buffering")?.send.ready().status).toBe("accepted")
  app.stop()
})

it("selects a shared draft through its group until the editor closes", () => {
  const app = openEditor(async () => {})
  const draft = () => f.select(app.view, editor.groups.open)?.children.draft
  f.select(draft(), "idle")?.send.edit({ draft: "Field notes" })
  app.view.send.preview?.()
  expect(f.select(draft(), "editing")?.data.draft).toBe("Field notes")
  app.view.send.close?.()
  expect(f.select(app.view, editor.groups.open)).toBeUndefined()
  expect(f.select(draft(), "editing")).toBeUndefined()
  app.stop()
})

it("retries a failed download without resuming one the user paused", () => {
  const transfer = f.machine("running", {
    running: { pause: "paused", fail: "failed" },
    paused: { resume: "running" },
    failed: { resume: "running" },
  })
  const shelf = f.machine("open", {
    open: { files: f.child(transfer).each(() => ["notes", "map"]) },
  })
  const app = f.actor(shelf)
  const file = (id: string) => app.view.children.files?.get(id)
  file("notes")?.send.pause?.()
  file("map")?.send.fail?.()
  for (const id of ["notes", "map", "missing"]) f.select(file(id), "failed")?.send.resume()
  expect(file("notes")?.state).toBe("paused")
  expect(file("map")?.state).toBe("running")
  app.stop()
})
