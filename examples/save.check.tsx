/** @jsxImportSource @understudy-build/fsm/dom */
import * as f from "@understudy-build/fsm"
import { check, sample } from "@understudy-build/fsm/check"
import { actor } from "@understudy-build/fsm/dom"

const save = f.machine("idle", {
  idle: { submit: "saving" },
  saving: { persist: f.task({ done: "saved", fail: "failed" }) },
  failed: { retry: "saving", discard: "idle" },
  saved: {},
})

function Save({ session }: { session: f.ActorOf<typeof save> }) {
  const view = actor(session)
  const { submit, retry, discard } = view.send
  return (
    <section>
      {submit && <button onClick={submit}>Save</button>}
      {retry && <button onClick={retry}>Retry</button>}
      {discard && <button onClick={discard}>Discard</button>}
      <output>{view.state === "saving" ? "Saving…" : view.state === "saved" ? "Saved" : ""}</output>
    </section>
  )
}

// In a DOM test, assert checkSave().status === "checked".
// Change the Retry handler to discard to see the failing sequence.
export function checkSave() {
  return check(save, {
    render: (session) => <Save session={session} />,
    actions: [sample("Save"), sample("Retry"), sample("Discard")],
    tasks: { persist: [{ error: "Offline" }, { value: undefined }] },
    invariants: {
      "Retry is available after failure": ({ state, page }) =>
        state !== "failed" ||
        page.queryByRole<HTMLButtonElement>("button", { name: "Retry" })?.disabled === false,
      "Retry starts another write": ({ action, pending }) =>
        action?.kind !== "click" ||
        action.name !== "Retry" ||
        pending.some((job) => job.name === "persist"),
    },
  })
}
