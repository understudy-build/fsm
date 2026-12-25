import * as f from "@understudy-build/fsm"
import { type OutputOf, waitFor } from "@understudy-build/fsm/workflow"

import { search } from "./cases.js"
declare const view: f.ViewOf<typeof search>
declare const session: f.ActorOf<typeof search>
const result = await view.send.search({ city: "Paris" }).settled
if (result.lookup.status === "done") {
  const _place: string = result.lookup.value.place
  // @ts-expect-error no other result field
  void result.lookup.value.name
}
// @ts-expect-error one task is keyed by name, like several
void result.status
const _pending: Promise<typeof result> = session.view.send.search!({ city: "Paris" }).settled
// @ts-expect-error city required
view.send.search({ query: "Paris" })
if (view.is("loading")) {
  const cancel = view.send.cancel()
  // @ts-expect-error a send returns a plain step
  void cancel.then
}
import { account, loaded as ends } from "./account.js"
import { drafts, flushed } from "./drafts.js"
import { paymentMachine, settled as paymentEnds } from "./payment.js"
declare const user: f.ViewOf<typeof account>
const loaded = await waitFor(user.send.load({ user: "A", team: "B" }), ends)
if (loaded.status === "done" && loaded.state === "ready") {
  const _name: string = loaded.data.profile.name
  const _permissions: readonly ("read" | "write")[] = loaded.data.permissions
}
if (loaded.status === "done" && loaded.state === "failed") {
  const _reason: "timeout" | "profile" | "permissions" = loaded.data.reason
}
declare const bill: f.ViewOf<typeof paymentMachine, "idle">
const paid = await waitFor(bill.send.pay({ invoice: "inv" }), paymentEnds)
if (paid.status === "done" && paid.state === "redirecting") {
  const _url: string = paid.data.url
  // @ts-expect-error no unrelated payload
  void paid.data.error
}
if (paid.status === "done" && paid.state === "payFailed") {
  const _error: unknown = paid.data.error
}
const _ended: "done" | "cancelled" | "stale" | "stopped" | "refused" = paid.status
if (paid.status === "refused") {
  const _target: "paying" = paid.reason.state
  const _issues: readonly f.Issue[] = paid.reason.issues
}
declare const doc: f.ViewOf<typeof drafts>
const saved = await waitFor(doc.send.flush(), flushed)
if (saved.status === "done" && saved.state === "failed") {
  const _draft: string = saved.data.draft
}
const immediate = doc.send.edit({ draft: "A" })
// @ts-expect-error editing does not await the debounce
void immediate.then
// @ts-expect-error wrong completion state
void waitFor(immediate, ["unknown"])
import { parallel, guarded } from "./evolution.js"
declare const two: f.ViewOf<typeof parallel, "idle">
declare const guardedView: f.ViewOf<typeof guarded, "idle">
const parallelRun = two.send.search()
// @ts-expect-error a send returns a plain step even when it starts tasks
const _promise: Promise<unknown> = parallelRun
const { lookup, audit } = await parallelRun.settled
const _status: "done" | "failed" | "cancelled" | "stale" | "stopped" = lookup.status
if (audit.status === "done") {
  const _empty: void = audit.value
}
const profile = await user.send.load({ user: "Eli", team: "B" }).tasks.profile
if (profile.status === "done") {
  const _name: string = profile.value.name
}
// @ts-expect-error a timer is not an awaitable task
void user.send.load({ user: "Eli", team: "B" }).tasks.deadline
// @ts-expect-error unknown task
void parallelRun.tasks.missing
const _only: typeof result.lookup = await view.send.search({ city: "Lyon" }).tasks.lookup
const _onlyLookup: Promise<typeof lookup> = parallelRun.tasks.lookup
const guardedResult = await guardedView.send.search({ city: "" }).settled
if (guardedResult.lookup.status === "refused") {
  const _why: "empty" = guardedResult.lookup.reason
}
// @ts-expect-error a wait must name at least one state
void waitFor(immediate, [])
// @ts-expect-error instrumentation belongs to simulation
f.actor(parallel, { tasks: { lookup: async () => {}, audit: async () => {} }, onStep: () => {} })
import { directory } from "./subset.js"
declare const app: f.ActorOf<typeof directory>
const run = app.view.send.load!({ user: "Eli", team: "A" })
const { profile: person, permissions } = run.tasks
const [personResult, rights] = await Promise.all([person, permissions])
if (personResult.status === "done") {
  const _name: string = personResult.value.name
  // @ts-expect-error profile has no permissions
  void personResult.value.permissions
}
if (rights.status === "done") {
  const _rights: readonly ("read" | "write")[] = rights.value
}
if (personResult.status === "refused") {
  const _reason: "missing user" = personResult.reason
}
// @ts-expect-error individual outcomes need await
void person.status
const all = await run.settled
const _person: typeof personResult = all.profile
const _permissions: typeof rights = all.permissions
if (all.audit.status === "done") {
  const _audit: void = all.audit.value
}

import { timed } from "./output.js"
const log: OutputOf<typeof timed>[] = []
f.actor(timed, { onOutput: (item) => log.push(item) })
// @ts-expect-error a machine declaring outputs needs a consumer
f.actor(timed)
// @ts-expect-error delivery takes one callback
f.actor(timed, { onOutput: { loaded() {}, expired() {} } })
