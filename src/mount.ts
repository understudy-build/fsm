import {
  takeTask,
  takeWatch,
  type ChildPlan,
  type Plan,
  type Services as Bound,
} from "./activity.js"
import type { Key, Options } from "./actor.js"
import { complete, select, start, terminal, type Branches, type Slot } from "./branches.js"
import type { ChildRef } from "./child.js"
import { adopt } from "./journal.js"
import type { Host, Owner, Selection, Work } from "./lifetime.js"
import type { Machine } from "./machine.js"
import { fault, invalid, runtime, rawBrowser, type Event, type Snapshot } from "./model.js"
import { expose } from "./ref.js"
import { capture, tree } from "./tree.js"
import { render, views, descendants } from "./view.js"

declare const process: { env: { NODE_ENV?: string } }

type RuntimeModel = Machine<Snapshot, Event, unknown, unknown, {}, unknown, never>
type RuntimeRef = ChildRef<Snapshot, Event, {}, unknown, unknown>

// Fail before any parent work starts, including for currently inactive descendants.
function validate(plans: readonly Plan[], services: Bound | undefined) {
  const tasks = new Map<string, unknown>(Object.entries(services?.tasks ?? {}))
  const watches = new Map<string, unknown>(Object.entries(services?.watch ?? {}))
  const children = new Map(Object.entries(services?.children ?? {}))
  for (const plan of plans) {
    if (plan.kind === "task") {
      takeTask(tasks, plan)
      if (plan.release) takeTask(tasks, { name: plan.release })
    } else if (plan.kind === "watch") {
      takeWatch(watches, plan.name)
    } else if ("members" in plan) {
      for (const { model, name } of plan.members) {
        validate(model.plans, children.get(name))
        children.delete(name)
      }
    }
  }
  if ((rawBrowser ? "production" : process.env.NODE_ENV) === "production") return
  if (tasks.size) invalid("Unknown task binding")
  if (watches.size) invalid("Unknown watch binding")
  if (children.size) invalid("Unknown child binding")
}

type Handle = {
  ref: RuntimeRef
  view: ReturnType<typeof render> | undefined
  detach: () => (() => void) | undefined
}

// Only the live adapter owns handles. The selection, join results and order
// of activation come from the same slots as an immutable position.
export function mount(plans: readonly Plan[], host: Host): Work {
  const { opts, control, handles, queue, listeners } = host
  const children = plans.filter((plan) => plan.kind === "child")
  const services = new Map(Object.entries(opts?.children ?? {}))
  // Regions take their own plans off this list.
  const jobs = plans.filter((plan) => plan.kind !== "child") as Exclude<
    Plan,
    { members: unknown }
  >[]
  const work = jobs[0]?.[runtime](jobs, { ...host, opts: { ...opts, children: undefined } })
  if (!control) validate(plans, opts)
  const store = views()
  const restore = opts?.restore
  let branches: Branches<Handle> | undefined =
    restore && !host.owner?.terminal(host.entry)
      ? select(children, { step: host.entry, restore: restore.children })
      : undefined
  // Read handles and snapshots in selection order, including retained visits.
  function keyed(plan: ChildPlan, field: "ref" | "view") {
    const items = new Map<Key, unknown>()
    const family = branches?.get(plan)
    if (family)
      for (const { id, child } of family.values()) {
        const value = child.active?.[field]
        if (value) items.set(id!, value)
      }
    return items.size ? items : undefined
  }
  for (const plan of children)
    for (const member of plan.members) {
      Object.defineProperty(handles, member.name, {
        enumerable: true,
        get: () =>
          plan.keys ? keyed(plan, "ref") : branches?.get(plan)?.get(member)?.child.active?.ref,
      })
    }
  let starting = false
  const hooks = new Set<() => void>()
  const ping = () => {
    for (const fn of hooks) fn()
  }
  Object.defineProperty(handles, tree, {
    value: { views: store, branches: () => branches, busy: () => starting, hooks },
  })

  function launch(slot: Slot<Handle>, plan: ChildPlan) {
    const {
      member,
      id,
      child: { saved },
    } = slot
    const { name } = member
    const model = member.model as RuntimeModel
    const service = services.get(name)
    const initial = service?.initial
    const childControl = control?.child(
      name,
      { edges: model.edges, read: () => slot.child.active?.ref },
      id,
    )
    const settings = {
      ...service,
      restore: saved,
      initial: saved
        ? undefined
        : typeof initial === "function"
          ? initial(id ?? host.get().data)
          : initial,
      clock: opts?.clock,
      // Component bindings publish callback changes after the render commits.
      get onOutput() {
        return childControl?.onOutput ?? service?.onOutput
      },
      get onError() {
        return service?.onError
      },
    } as Options<Snapshot, Event, unknown, {}>
    const retained = () => branches?.get(plan)?.get(id ?? member) === slot
    const current = () => slot.child.active?.ref === ref
    if (!retained() || !listeners.size) return
    const exits = (state: Snapshot) => terminal(member, state)
    const owner: Owner = {
      report: host.report,
      terminal: exits,
      retain(state, live) {
        if (!exits(state)) return
        const retained: Selection = new Map()
        for (const [job, activation] of live)
          if (job.keep?.(state.state)) retained.set(job, activation)
        return retained
      },
      commit(state) {
        if (!current()) return
        if (!exits(state)) return show(true)
        const event = complete(slot, { family: branches!.get(plan)!, plan, state })
        const result = slot.child.saved!
        if (event) slot.child = { saved: { ...result, completion: "pending" } }
        detach(true)?.()
        if (event && retained())
          host.send({
            event,
            accept: retained,
            commit: (step) => {
              const accepted = step.status === "accepted"
              step[fault]?.(host.report)
              slot.child = { saved: accepted ? result : { ...result, completion: "refused" } }
              if (!accepted) ping()
            },
          })
      },
    }
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
      adopt(owner, { handles: host.handles, name, id })
    const session = host.session(model, { opts: settings, control: childControl, owner })
    const ref = expose(model, session)
    const nested = descendants(ref)
    function show(visible: boolean, notify = true) {
      handle.view = visible ? session.view() : undefined
      store.publish(
        { name, notify: notify ? host.notify : undefined },
        id === undefined ? handle.view : keyed(plan, "view"),
      )
      if (notify) ping()
    }
    const unlisten = nested?.listen(() => {
      if (current()) show(true)
    })
    function detach(notify = false) {
      unlisten?.()
      const cleanup = session.close()
      show(false, notify)
      return cleanup
    }
    const handle: Handle = { ref, detach, view: undefined }
    slot.child = { active: handle }
    try {
      session.start()
    } catch (error) {
      slot.child = { saved }
      detach()?.()
      throw error
    }
  }

  return {
    start(state) {
      branches ??= select(children, { step: { kind: "enter", ...state } })
      starting = true
      try {
        start(branches, {
          plans,
          ready: () => listeners.size > 0 && !queue.size,
          work: (index) => work!.start(state, index),
          launch(slot, plan) {
            try {
              launch(slot, plan)
            } catch (cause) {
              host.report(cause)
            }
          },
        })
      } finally {
        starting = false
      }
      if (!queue.size) ping()
    },
    interrupt() {
      work?.interrupt()
    },
    release(step, mail) {
      const { kind } = step
      const previous = branches
      const next =
        step.kind === "stop" || host.owner?.terminal(step)
          ? undefined
          : step.kind === "pause"
            ? previous
            : select(children, { step, previous })
      const abort = work?.release(step, mail)
      branches = next
      if (kind === "stop") store.clear()
      const leaving: (() => void)[] = []
      if (previous)
        for (const [plan, family] of previous) {
          for (const [key, slot] of family) {
            const { active } = slot.child
            if (!active || (kind !== "pause" && next?.get(plan)?.get(key) === slot)) continue
            slot.child = { saved: kind === "pause" ? capture(active.ref) : undefined }
            const cleanup = active.detach()
            if (cleanup) leaving.push(cleanup)
          }
          // The parent commit will notify observers, even if no child changed.
          if (plan.keys && mail && next?.has(plan))
            store.publish({ name: plan.name }, keyed(plan, "view"))
        }
      return () => {
        for (const stop of leaving) stop()
        abort?.()
      }
    },
  }
}
