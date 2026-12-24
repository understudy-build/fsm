import { autoSave } from "../examples/auto-save.js"
import { virtualClock } from "../src/verify.js"

export function mount(root: HTMLElement) {
  const button = (id: string) => root.querySelector<HTMLButtonElement>("#" + id)!
  const toggle = button("mount")
  const finish = button("finish")
  const fail = button("fail")
  const reset = button("reset")
  const history: string[] = []
  const saved = new Set<string>()
  const failed = new Set<string>()
  const clock = virtualClock()
  let inflight: { draft: string; result: PromiseWithResolvers<void> } | undefined
  let leave: (() => void) | undefined
  let disposed = false

  const app = autoSave(
    (draft) => {
      const result = Promise.withResolvers<void>()
      inflight = { draft, result }
      failed.delete(draft)
      history.push(draft)
      return result.promise
    },
    { clock, run: "observed" },
  )

  function draw() {
    if (disposed) return
    const state = app.get()
    const active = inflight?.draft
    const waiting =
      state.state === "saving" ? (active ? state.data.queued : state.data.current) : undefined
    const retry = state.state === "failed" && leave
    root.querySelector("#editor")!.textContent = leave ? "Mounted" : "Unmounted"
    for (const draft of ["A", "B"]) {
      const row = root.querySelector("#" + draft.toLowerCase())!
      const labels = [
        waiting === draft ? "Waiting" : "",
        active === draft ? "Writing" : "",
        saved.has(draft) ? "Saved" : failed.has(draft) ? "Failed" : "",
      ]
      row.querySelectorAll("i").forEach((cell, index) => {
        const value = labels[index]!
        cell.textContent = value
        cell.className = value.toLowerCase()
      })
    }
    toggle.textContent = leave ? "Unmount editor" : "Remount editor"
    finish.disabled = !active && !retry
    finish.textContent = active
      ? "Finish " + active
      : retry
        ? "Retry " + state.data.draft
        : "Finish"
    fail.disabled = !active
    fail.textContent = active ? "Fail " + active : "Fail"
    const output = root.querySelector("output")!
    if (state.state === "failed") {
      output.textContent = leave
        ? `The latest draft is still available. Retry ${state.data.draft} to save it.`
        : "The latest draft is still available. Remount the editor to retry."
    } else if (active && !leave) {
      output.textContent = "The editor is gone. The current write can still finish."
    } else if (active) {
      output.textContent = waiting
        ? "Editing B kept A running. Only one request has started."
        : `Writing ${active}. No other draft is waiting.`
    } else {
      output.textContent = waiting
        ? "A finished. B will wait until the editor returns."
        : "The latest draft is saved. No work remains."
    }
    root.querySelector("#trace")!.textContent =
      "State  " + state.state + "   ·   Requests  " + history.join(" → ")
  }
  function toggleEditor() {
    if (leave) {
      leave()
      leave = undefined
    } else leave = app.subscribe(() => queueMicrotask(draw))
    draw()
  }
  function dispose() {
    disposed = true
    app.stop()
    inflight?.result.resolve()
  }
  toggle.onclick = toggleEditor
  finish.onclick = () => {
    if (!inflight) {
      if (leave) app.view.send.retry?.()
      return
    }
    saved.add(inflight.draft)
    inflight.result.resolve()
    inflight = undefined
    queueMicrotask(draw)
  }
  fail.onclick = () => {
    if (!inflight) return
    failed.add(inflight.draft)
    inflight.result.reject(new Error("Offline"))
    inflight = undefined
    queueMicrotask(draw)
  }
  reset.onclick = () => {
    dispose()
    mount(root)
  }
  leave = app.subscribe(() => queueMicrotask(draw))
  app.view.send.edit?.({ draft: "A" })
  clock.advance(1500)
  app.view.send.edit?.({ draft: "B" })
  draw()
}
