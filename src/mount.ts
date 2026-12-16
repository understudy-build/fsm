import { takeTask, takeWatch, type ChildPlan, type Plan, type Services as Bound } from "./activity.js"
import type { ChildRef } from "./child.js"
import type { Key, Options } from "./actor.js"
import { expose, observers, stale } from "./ref.js"
import { complete, select, start, terminal, type Branches, type Slot } from "./branches.js"
import type { Machine } from "./machine.js"
import { invalid, type Tagged } from "./model.js"
import type { Host, Work } from "./lifetime.js"
import { capture, encodeKey, tree, type Node } from "./tree.js"
import { lastActions, snapshot, views, descendants } from "./view.js"

type RuntimeModel = Machine<Tagged, Tagged, Tagged, unknown, {}, unknown, never>
type RuntimeRef = ChildRef<Tagged, Tagged, {}, Tagged, unknown>

// Fail before any parent work starts, including for currently inactive descendants.
function validate(plans: readonly Plan[], services: Bound | undefined) {
  const tasks = new Map<string, unknown>(Object.entries(services?.tasks ?? {}))
  const watches = new Map<string, unknown>(Object.entries(services?.watch ?? {}))
  const children = new Map(Object.entries(services?.children ?? {}))
  for (const plan of plans) {
    if (plan.kind === "task") {
      takeTask(tasks, plan.name)
      if (plan.release) takeTask(tasks, plan.release)
    } else if (plan.kind === "watch") {
      takeWatch(watches, plan.name)
    } else if (plan.kind === "child") {
      for (const { model, name } of plan.members) {
        validate(model.plans, children.get(name))
        children.delete(name)
      }
    }
  }
  if (tasks.size) invalid("Unknown task binding")
  if (watches.size) invalid("Unknown watch binding")
  if (children.size) invalid("Unknown child binding")
}

type Handle = {
  ref: RuntimeRef
  view: ReturnType<typeof snapshot> | undefined
  detach: () => (() => void) | undefined
}

// Only the live adapter owns handles. The selection, join results and order
// of activation come from the same slots as an immutable position.
export function mount(plans: readonly Plan[], host: Host): Work {
  const { opts, control, handles, queue, listeners } = host
  const children = plans.filter((plan) => plan.kind === "child")
  const services = new Map(Object.entries(opts?.children ?? {}))
  const jobs = plans.filter((plan) => plan.kind !== "child")
  const work = jobs[0]?.manage(jobs, { ...host, opts: { ...opts, children: undefined } })
  if (!control) validate(plans, opts)
  const store = views()
  const restore = opts?.restore
  let branches: Branches<Handle> | undefined =
    restore && !host.owner?.terminal(host.entry.state)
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
  Object.defineProperty(handles, tree, {
    value: {
      views: store,
      capture() {
        const result: Record<string, Node | Record<string, Node>> = Object.create(null)
        if (branches)
          for (const family of branches.values()) {
            for (const {
              member,
              id,
              child: { active, saved },
            } of family.values()) {
              const node = active ? capture(active.ref) : saved
              if (!node) continue
              if (id === undefined) result[member.name] = node
              else {
                const map = (result[member.name] ??= Object.create(null)) as Record<string, Node>
                map[encodeKey(id)] = node
              }
            }
          }
        return result
      },
    },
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
      initial: saved ? undefined : typeof initial === "function" ? initial(id ?? host.get()) : initial,
      clock: opts?.clock,
      // Component bindings publish callback changes after the render commits.
      get onStep() {
        return childControl?.onStep ?? service?.onStep
      },
      get onOutput() {
        return childControl?.onOutput ?? service?.onOutput
      },
      get onError() {
        return service?.onError ?? host.report
      },
    } as Options<Tagged, Tagged, Tagged, unknown, {}>
    const retained = () => branches?.get(plan)?.get(id ?? member) === slot
    const current = () => slot.child.active?.ref === ref
    if (!retained() || !listeners.size) return
    const exits = (state: Tagged) => terminal(member, state)
    const session = host.session(model, {
      opts: settings,
      control: childControl,
      owner: {
        terminal: exits,
        commit(state) {
          if (!current()) return
          if (!exits(state)) return show(state)
          const event = complete(slot, { family: branches!.get(plan)!, plan, state })
          const result = slot.child.saved!
          if (event) slot.child = { saved: { ...result, completion: "pending" } }
          detach(true)?.()
          if (event && retained())
            host.send({
              event,
              accept: retained,
              commit: (accepted) => {
                slot.child = { saved: accepted ? result : { ...result, completion: "refused" } }
              },
            })
        },
      },
    })
    const app = expose(model, session)
    const nested = descendants(app)
    function show(state?: Tagged, notify = true) {
      handle.view =
        state && snapshot(state, { actions: app.at(state._tag as never)!, children: nested?.get() })
      store.publish(
        { name, notify: notify ? host.notify : undefined },
        id === undefined ? handle.view : keyed(plan, "view"),
      )
    }
    const ref: RuntimeRef & { [lastActions]: typeof app.at } = {
      children: app.children,
      get: app.get,
      get [observers]() {
        return current() ? app[observers] : undefined
      },
      [lastActions]: app.at,
      at: (tag) => (current() ? app.at(tag) : undefined),
      can: (event) => current() && app.can(event),
      attempt: (event) => (current() ? app.attempt(event) : stale),
      subscribe: (listener) => (current() ? app.subscribe(listener) : () => {}),
    }
    const unlisten = nested?.listen(() => {
      if (current()) show(app.get())
    })
    function detach(notify = false) {
      unlisten?.()
      const cleanup = session.detach()
      show(undefined, notify)
      return cleanup
    }
    const handle: Handle = { ref, detach, view: undefined }
    slot.child = { active: handle }
    try {
      app.start()
    } catch (error) {
      slot.child = { saved }
      detach()?.()
      throw error
    }
  }

  return {
    start(state: Tagged) {
      branches ??= select(children, { step: { kind: "enter", state } })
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
    },
    release(step, event) {
      const { kind } = step
      const previous = branches
      const next =
        step.kind === "stop" || host.owner?.terminal(step.state)
          ? undefined
          : step.kind === "pause"
            ? previous
            : select(children, { step, previous })
      const abort = work?.release(step, event)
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
          if (plan.keys && event && next?.has(plan))
            store.publish({ name: plan.name }, keyed(plan, "view"))
        }
      return () => {
        for (const stop of leaving) stop()
        abort?.()
      }
    },
  }
}
