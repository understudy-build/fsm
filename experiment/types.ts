import * as f from "@local/fsm"
import { search } from "./cases.js"
declare const view: f.ViewOf<typeof search>
declare const session: f.ActorOf<typeof search>
const result = await view.send.search({ city: "Paris" })
if (result.lookup._tag === "done") {
  const _place: string = result.lookup.value.place
  // @ts-expect-error no other result field
  void result.lookup.value.name
}
// @ts-expect-error one task is keyed by name, like several
void result._tag
const _pending: Promise<typeof result> = session.at("idle")!.search({ city: "Paris" })
// @ts-expect-error city required
view.send.search({ query: "Paris" })
if (view.is("loading")) {
  const cancel = view.send.cancel()
  // @ts-expect-error synchronous
  void cancel.then
}
import { account } from "./account.js"
import { paymentMachine } from "./payment.js"
import { drafts } from "./drafts.js"
declare const user: f.ViewOf<typeof account>
const loaded = await user.send.load({ user: "A", team: "B" })
if (loaded._tag === "ready") {
  const _name: string = loaded.profile.name
  const _permissions: readonly ("read" | "write")[] = loaded.permissions
}
if (loaded._tag === "failed") {
  const _reason: "timeout" | "profile" | "permissions" = loaded.reason
}
declare const bill: f.ViewOf<typeof paymentMachine, "idle">
const paid = await bill.send.pay({ invoice: "inv" })
if (paid._tag === "redirecting") {
  const _url: string = paid.url
  // @ts-expect-error no unrelated payload
  void paid.error
}
if (paid._tag === "payFailed") {
  const _error: unknown = paid.error
}
const _tag: "paid" | "payFailed" | "redirecting" | "idle" | "cancelled" | "stale" | "stopped" =
  paid._tag
declare const doc: f.ViewOf<typeof drafts>
const saved = await doc.send.flush()
if (saved._tag === "failed") {
  const _draft: string = saved.draft
}
const immediate = doc.send.edit({ draft: "A" })
// @ts-expect-error editing does not await the debounce
void immediate.then
// @ts-expect-error wrong completion state
f.machine("idle", { idle: { go: f.request("busy", { until: ["unknown"] }) }, busy: {} })
import { parallel, guarded } from "./evolution.js"
declare const two: f.ViewOf<typeof parallel, "idle">
declare const guardedView: f.ViewOf<typeof guarded, "idle">
const parallelRun = two.send.search()
const _promise: Promise<unknown> = parallelRun
const { lookup, audit } = await parallelRun
const _status: "done" | "failed" | "cancelled" | "stale" | "stopped" = lookup._tag
if (audit._tag === "done") {
  const _empty: void = audit.value
}
const profile = await user.send.load({ user: "Eli", team: "B" }).profile
if (profile._tag === "done") {
  const _name: string = profile.value.name
}
// @ts-expect-error a timer is not an awaitable task
void user.send.load({ user: "Eli", team: "B" }).deadline
// @ts-expect-error unknown task
void parallelRun.missing
const _only: typeof result.lookup = await view.send.search({ city: "Lyon" }).lookup
const _onlyLookup: Promise<typeof lookup> = parallelRun.lookup
const guardedResult = await guardedView.send.search({ city: "" })
if (guardedResult.lookup._tag === "refused") {
  const _why: "empty" = guardedResult.lookup.reason
}
// @ts-expect-error a workflow must name at least one terminal state
f.request("busy", { until: [] })
// @ts-expect-error instrumentation belongs to simulation
f.actor(parallel, { tasks: { lookup: async () => {}, audit: async () => {} }, onStep: () => {} })
import { directory } from "./subset.js"
declare const app: f.ActorOf<typeof directory>
const run = app.at("idle")!.load({ user: "Eli", team: "A" })
const { profile: person, permissions } = run
const [personResult, rights] = await Promise.all([person, permissions])
if (personResult._tag === "done") {
  const _name: string = personResult.value.name
  // @ts-expect-error profile has no permissions
  void personResult.value.permissions
}
if (rights._tag === "done") {
  const _rights: readonly ("read" | "write")[] = rights.value
}
if (personResult._tag === "refused") {
  const _reason: "missing user" = personResult.reason
}
// @ts-expect-error individual outcomes need await
void person._tag
const all = await run
const _person: typeof personResult = all.profile
const _permissions: typeof rights = all.permissions
if (all.audit._tag === "done") {
  const _audit: void = all.audit.value
}

const job = f.task({ done: "idle", fail: "idle" })
declare const reserved: Record<"then", typeof job>
// @ts-expect-error a task cannot shadow Promise.then
f.machine("idle", { idle: { go: "busy" }, busy: reserved })
// @ts-expect-error a task cannot shadow Promise.catch
f.machine("idle", { idle: { go: "busy" }, busy: { catch: job } })
// @ts-expect-error a task cannot shadow Promise.finally
f.machine("idle", { idle: { go: "busy" }, busy: { finally: job } })
const _then = run.then((results) => results.profile)
const _catch = run.catch(() => undefined)
const _finally = run.finally(() => {})
import { timed } from "./output.js"
import type { OutputOf } from "@local/fsm/output"
const log: OutputOf<typeof timed>[] = []
f.actor(timed, { onOutput: (item) => log.push(item) })
// @ts-expect-error a machine declaring outputs needs a consumer
f.actor(timed)
// @ts-expect-error delivery takes one callback
f.actor(timed, { onOutput: { loaded() {}, expired() {} } })
