import type { ChildPlan, Plan, Services as Bound } from "./activity.js"
import type { Key } from "./actor.js"
import { choose, complete, start, type Branches, type Slot } from "./branches.js"
import type { ChildRef } from "./child.js"
import { adopt } from "./journal.js"
import type { Host, Job, Owner, Work } from "./lifetime.js"
import { takeSupply } from "./loan.js"
import { fault, invalid, runtime, rawBrowser, type Event, type Snapshot } from "./model.js"
import { checkNames } from "./names.js"
import { terminal, tree, type Branch } from "./nodes.js"
import { expose } from "./ref.js"
import { takeTask, takeWatch } from "./service.js"
import type { Options } from "./session.js"
import type { RuntimeModel } from "./transition.js"
import { views, descendants, type render } from "./view.js"

declare const process: { env: { NODE_ENV?: string } }

type RuntimeRef = ChildRef<Snapshot, Event, {}, unknown, unknown>

// Fail before any parent work starts, including for currently inactive descendants.
function validate(plans: readonly Plan[], host: Pick<Host, "opts" | "control">) {
  const children: Record<string, Bound | undefined> = Object.assign(
    Object.create(null),
    host.opts?.children,
  )
  for (const plan of plans) {
    if ("needs" in plan && plan.needs) takeSupply(host, plan.needs.name)
    else if (plan.kind === "task") {
      takeTask(host, plan)
      if (plan.release) takeTask(host, { name: plan.release })
    } else if (plan.kind === "watch") {
      takeWatch(host, plan.name)
    } else if ("members" in plan) {
      for (const { model, name } of plan.members) {
        validate(model.plans, { opts: children[name], control: undefined })
        delete children[name]
      }
    }
  }
  if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") {
    checkNames(host.opts, plans)
    if (Object.keys(children).length) invalid("Unknown child binding")
  }
}

type Handle = {
  ref: RuntimeRef
  view: ReturnType<typeof render> | undefined
  paused: boolean
  pause: () => (() => void) | undefined
  resume: () => void
  detach: () => (() => void) | undefined
}

// Only the live adapter owns handles. The selection, join results and order
// of activation come from the same slots as an immutable position.
export function mount(plans: readonly Plan[], host: Host): Work {
  const { opts, control, handles, waiting, running } = host
  const children = plans.filter((plan) => plan.kind === "child")
  const services = new Map(Object.entries(opts?.children ?? {}))
  // Regions take their own plans off this list.
  const jobs = plans.filter((plan) => plan.kind !== "child") as Job[]
  const work = jobs[0]?.[runtime](jobs, { ...host, opts: { ...opts, children: undefined } })
  if (!control) validate(plans, host)
  const store = views(handles)
  const restore = opts?.restore
  let branches: Branches<Handle> | undefined =
    restore && host.entry && !host.owner?.terminal(host.entry)
      ? choose(children, { step: host.entry, restore: restore.children })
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
  let phase: ReturnType<Branch["phase"]> = "waiting"
  const branch: Branch = {
    clock: opts?.clock,
    views: store,
    branches: () => branches,
    phase: () => phase,
  }
  const ping = () => branch.hooks?.forEach((tell) => tell())
  Object.defineProperty(handles, tree, { value: branch })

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
    } as Options<Snapshot, Event, unknown, {}>
    const retained = () => branches?.get(plan)?.get(id ?? member) === slot
    const current = () => slot.child.active?.ref === ref
    if (!retained() || !running()) return
    const exits = (state: Snapshot) => terminal(member, state)
    const owner: Owner = {
      running,
      report: host.report,
      terminal: exits,
      commit(state) {
        if (!current()) return
        if (!exits(state)) return show(true)
        const event = complete(slot, { family: branches!.get(plan)!, plan, state })
        const result = slot.child.saved!
        if (event) {
          slot.child = { saved: { ...result, completion: "pending" } }
          phase = "waiting"
        }
        detach(true)?.()
        if (event && retained())
          host.send({
            event,
            accept: retained,
            commit: (step) => {
              const { status } = step
              step[fault]?.(host.report)
              slot.child = { saved: result }
              if (status === "accepted") return
              const completion = status === "cancelled" ? "failed" : "refused"
              slot.child = { saved: { ...result, completion } }
              // While the actor runs, its work starts again after this step and settles it.
              if (!running()) ping()
            },
          })
      },
    }
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
      adopt(owner, { handles: host.handles, name, id })
    const session = host.session(model, {
      opts: settings,
      control: childControl,
      owner,
      handlers: (childControl ? { onOutput: childControl.onOutput } : service) as
        | Pick<Options<Snapshot, Event, unknown, {}>, "onError">
        | undefined,
    })
    const ref = expose(model, session)
    // Every child keeps the functions below, so they must not hold the session object.
    const { view, close, pause, resume } = session
    const nested = descendants(ref)
    function show(visible: boolean, notify = true) {
      handle.view = visible ? view() : undefined
      store.publish(
        { name, notify: notify ? host.notify : undefined },
        id === undefined ? handle.view : () => keyed(plan, "view"),
      )
      if (notify) ping()
    }
    const unlisten = nested?.listen(() => {
      if (current()) show(true)
    })
    function detach(notify = false) {
      unlisten?.()
      const cleanup = close()
      show(false, notify)
      return cleanup
    }
    const handle: Handle = { ref, detach, pause, resume, paused: false, view: undefined }
    slot.child = { active: handle }
    try {
      session.start()
    } catch (error) {
      slot.child = { saved }
      detach()?.()
      throw error
    }
  }

  /** A guard or a key can throw, so read all of them before anything starts. */
  function prime(state: Snapshot) {
    work?.prime?.(state)
    branches ??= choose(children, { step: { kind: "enter", ...state } })
  }

  return {
    prime,
    start(state) {
      prime(state)
      phase = "starting"
      try {
        start(branches!, {
          plans,
          ready: () => running() && !waiting(),
          work: (index) => work!.start(state, index),
          launch(slot, plan) {
            const { active } = slot.child
            try {
              if (!active) launch(slot, plan)
              else if (active.paused) {
                active.paused = false
                active.resume()
              }
            } catch (cause) {
              host.report(cause)
            }
          },
        })
      } finally {
        phase = waiting() || !running() ? "waiting" : "settled"
      }
      if (!waiting()) ping()
    },
    interrupt() {
      work?.interrupt()
    },
    rest() {
      if (phase === "settled" || !running()) return
      phase = "settled"
      ping()
    },
    prepare(step, mail) {
      const { kind } = step
      const previous = branches
      const next =
        kind === "stop" || host.owner?.terminal(step)
          ? undefined
          : kind === "pause"
            ? previous
            : choose(children, { step, previous })
      const commit = work?.prepare(step, mail)
      return (after) => {
        branches = next
        const settled = phase === "settled"
        phase = "waiting"
        if (kind === "stop") store.clear()
        for (const [plan, family] of previous ?? []) {
          // The same map means the same children, so their collection stands too.
          if (kind !== "pause" && next?.get(plan) === family) continue
          for (const [key, slot] of family) {
            const { active } = slot.child
            if (!active) continue
            let end = active.pause
            if (kind === "pause") active.paused = true
            else if (next?.get(plan)?.get(key) === slot) continue
            else {
              slot.child = { saved: undefined }
              end = active.detach
            }
            const cleanup = end()
            if (cleanup) after.push(cleanup)
          }
          // The parent commit will notify observers, even if no child changed.
          if (plan.keys && mail && next?.has(plan))
            store.publish({ name: plan.name }, () => keyed(plan, "view"))
        }
        commit?.(after)
        // The pause can come before the work starts again, so nothing else tells what happened.
        if (kind === "pause" && !settled) after.push(ping)
      }
    },
  }
}
