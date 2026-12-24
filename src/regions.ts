import type { Services } from "./activity.js"
import type { Flow } from "./automatic.js"
import type { Result } from "./graph.js"
import { alias, bound as remember, heed, moved, region as follow } from "./journal.js"
import type { Host, Reply, Schedule, Work } from "./lifetime.js"
import { bind, invalid, rawBrowser, runtime, stopped, type Event, type Snapshot } from "./model.js"
import type { Data, Member, Move, Moves, Site } from "./parallel.js"
import { expose, observers, sent } from "./ref.js"
import type { Call, Moment, Waiter } from "./send.js"
import { tree, type Handles } from "./tree.js"
import { render, views } from "./view.js"

declare const process: { env: { NODE_ENV?: string } }

type Sending = Moment & { waiters: Set<Waiter> }
type Mount = NonNullable<Flow["mount"]>
/** A send from the view of a region. It moves the whole machine, but reports to that region. */
type Post = Omit<Reply, "accept"> & {
  accept?: (() => boolean) | undefined
  event: Event
  moment?: Sending
  request?: Call | undefined
  /** Answer a region that ignored its own send while another one took it. */
  settle?: () => void
}
type RegionHost = Omit<Host, "send" | "entry"> & {
  entry?: Host["entry"]
  send: (mail: Post) => { status: string }
  /** The parent preview already contains every nested decision. */
  preview?: (event: Event) => Move | undefined
}
type Step = Parameters<Work["release"]>[0]
// One commit, even for regions inside regions. A subscriber must see all
// siblings detached and their signals aborted before it can send again.
type Commit = {
  schedule: Schedule
  aborts: (() => void)[]
  tells: (() => void)[]
}
type Change = { commit: Commit; mail: Post }
type Leave = "pause" | "enter" | "stop"
type Regional = Work & {
  regions?: {
    work: Work | undefined
    open(state: Snapshot, change?: Change): void
    move(step: Step, change: Change): void
    leave(kind: Leave, commit: Commit): void
  }
}

const ignored = Object.freeze({ status: "ignored" } as const)
const stale = Object.freeze({ status: "stale" } as const)
const none = new Map<never, never>()
// Every decision belongs to one step. A second preview from the same data is independent.
export const decided = new WeakMap<Snapshot | Result, Moves>()

function unused({ tasks, watch, children }: Services) {
  if (
    (rawBrowser ? "production" : process.env.NODE_ENV) !== "production" &&
    Object.keys({ ...tasks, ...watch, ...children }).length
  )
    invalid("Unknown binding")
}

// A region runs its work on the scheduler of its own machine. The parent keeps the state, the
// queue and the commit, so a region never decides or publishes anything alone.
function region(
  { name, model }: Member,
  options: { host: RegionHost; site: Site; services: Services },
) {
  const { host, site, services } = options
  const { report, notify, session, inbox, receipt, queue, listeners, opts } = host
  const handles: Handles = Object.create(null)
  const internal = new Set<string>(model.internal)
  let current: ReturnType<typeof visit> | undefined
  if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
    follow(handles, { parent: host.handles, name, model, get: () => current!.app.get() })
  const control = host.control?.child(name, {
    edges: model.edges,
    read: () => (current?.app[observers] ? current.ref : undefined),
  })
  const inner: RegionHost = {
    owner: undefined,
    opts: { ...services, clock: opts?.clock },
    handles,
    session,
    inbox,
    receipt,
    control,
    report,
    notify,
    get: () => current!.app.get(),
    internal,
    queue,
    listeners,
    preview,
    send(mail) {
      // Keep the envelope: it tells which nested region is waiting for this step.
      if (internal.has(mail.event.type))
        mail.event = { ...mail.event, type: name + "." + mail.event.type }
      return host.send(mail)
    },
  }
  const start = (model[runtime].mount ?? model.plans[0]?.[runtime]) as Mount | undefined
  const work: Regional | undefined = start?.(model.plans, inner as unknown as Host)
  if (!work) unused(services)

  function preview(event: Event): Move | undefined {
    if (host.preview) {
      const parent = host.preview(event)
      return parent && decided.get(parent.step)?.get(name)
    }
    const result = site.events[event.type]?.(host.get().data as Data, event.data)
    return result?.status === "accepted" ? result.moves.get(name) : undefined
  }

  /** One stay in the parent state. A handle to an earlier one reads its last state and sends nothing. */
  function visit(state: Snapshot) {
    const [waiters, cursor, trace] = inbox()
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") heed(handles, waiters)
    const subscribers = new Set<(state: Snapshot) => void>()
    let open = true
    let actions: object | undefined
    let view: ReturnType<typeof render> & { children?: object | undefined }
    let seen: Snapshot | undefined
    function deliver(moment: Sending, owns?: () => boolean) {
      const mail: Post = {
        event: moment.event as Event,
        moment,
        accept() {
          // Past this check an error belongs to the caller, as for any direct send.
          mail.accept = undefined
          return open && owns?.() !== false
        },
        settle() {
          if (!moment.step) trace(ignored, moment)
        },
        // The parent reports a dropped or refused message here. Its own work ignores the rest.
        request: {
          tasks: {},
          jobs: {},
          owns: () => false,
          end: (reason) => void trace(reason, moment),
        },
      }
      const step = host.send(mail)
      return "state" in step ? moment.step! : step
    }

    function bound() {
      const methods: object = model[bind](state, {
        internal,
        send(event, routes) {
          const request = routes && model[runtime].open?.(routes, { from: state.state, receipt })
          const moment = { event, request, waiters, cursor: cursor() }
          const owns = () => methods === actions
          return sent(owns() ? deliver(moment, owns) : trace(stale, moment), moment)
        },
      })
      if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
        remember(handles, methods)
      return methods
    }

    // The scheduler outlives this handle. Pin its descendants to their last
    // visits on close, before that same scheduler can open new ones.
    let refs = handles
    const children: Handles = nested ? Object.create(null) : handles
    if (nested) {
      for (const key of Object.keys(handles))
        Object.defineProperty(children, key, { enumerable: true, get: () => refs[key] })
      if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
        alias(children, handles)
    }
    const app = {
      get [observers]() {
        return open ? waiters : undefined
      },
      internal,
      children,
      get: () => state,
      view() {
        if (!open) return view
        const send = (actions ??= bound())
        const children = handles[tree]?.views.get()
        if (seen !== state || view.send !== send || view.children !== children)
          view = render((seen = state), { send, children })
        return view
      },
      enqueue: ({ event }: { event: Event }) => deliver({ event, waiters }),
      subscribe(listener: (state: Snapshot) => void) {
        const entry = (next: Snapshot) => listener(next)
        if (open) subscribers.add(entry)
        return () => void subscribers.delete(entry)
      },
    }
    const ref = expose(
      { can: (_: Snapshot, event: Event) => !!preview(event) } as never,
      app as never,
    )

    return {
      app,
      ref,
      move({ step, state: next, event }: Move, mail: Post) {
        const prev = state
        state = next
        if (step.kind === "enter") actions = undefined
        if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
          moved(handles, next, step.kind)
        return () => {
          trace(step, waiters === mail.moment?.waiters ? mail.moment : { event })
          control?.onStep({ prev, event, step })
          for (const listener of Array.from(subscribers))
            if (subscribers.has(listener)) notify(listener, state)
          if (control) for (const output of step.outputs) control.onOutput(output)
        }
      },
      close() {
        app.view()
        if (nested) refs = { ...handles }
        open = false
        if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
          moved(handles, state, "close")
        return () => {
          trace(stopped)
          subscribers.clear()
        }
      },
      /** The part of a message that the work of this region may read. */
      own: (mail: Post, event: Event): Post => ({
        ...mail,
        event,
        request: waiters === mail.moment?.waiters ? mail.moment.request : undefined,
      }),
    }
  }

  // The root owns the commit. Nested schedulers add their own work and
  // descendants to it without starting another delivery.
  const nested = work?.regions
  const local = nested ? nested.work : work
  function retire(step: Step, { commit, mail }: { commit: Commit; mail?: Post }) {
    if (local)
      commit.aborts.push(local.release(step, mail && { ...mail, schedule: commit.schedule }))
  }

  return {
    name,
    ref: () => current?.ref,
    view: () => current!.app.view(),
    get: () => current!.app.get(),
    prepare: (step: Step, schedule?: Schedule) => work?.prepare?.(step, schedule),
    open(state: Snapshot, change?: Change) {
      current = visit(state)
      if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
        moved(handles, state, "open")
      if (change) retire({ kind: "enter", ...state }, change)
      nested?.open(state, change)
    },
    move(move: Move, { mail, commit }: Change) {
      const change = { commit, mail: current!.own(mail, move.event) }
      retire(move.step, change)
      nested?.move(move.step, change)
      commit.tells.push(current!.move(move, mail))
    },
    leave(kind: Leave, commit: Commit) {
      retire({ kind, ...current!.app.get() }, { commit })
      const tell = kind !== "pause" && current!.close()
      nested?.leave(kind, commit)
      if (tell) commit.tells.push(tell)
    },
    start: () => work?.start(current!.app.get()),
    interrupt: () => work?.interrupt(),
  }
}
type Region = ReturnType<typeof region>

/** Follow the state of one machine with the regions that it runs, beside its ordinary work. */
export function regions(sites: ReadonlyMap<string, Site>, inner: Mount | undefined): Mount {
  return (plans, session) => {
    const host = session as unknown as RegionHost
    const { opts, handles } = host
    const children: Record<string, Services | undefined> = Object.assign(
      Object.create(null),
      opts?.children,
    )
    const rest = plans.filter((plan) => plan.kind !== "parallel")
    const all = new Map<string, Region[]>()
    for (const [state, site] of sites)
      all.set(
        state,
        site.members.map((member) => {
          const { [member.name]: services = {} } = children
          delete children[member.name]
          return region(member, { host, site, services })
        }),
      )
    const services = { ...opts, children }
    const start = inner ?? (rest[0]?.[runtime] as Mount | undefined)
    const work: Work | undefined = start?.(rest, { ...session, opts: services })
    if (!work) unused(services)
    if (!handles[tree])
      Object.defineProperty(handles, tree, {
        value: { views: views(), branches: () => none, busy: () => false, hooks: new Set() },
      })
    const store = handles[tree]!.views
    let active: Region[] = []
    for (const [, group] of all)
      for (const item of group)
        Object.defineProperty(handles, item.name, {
          enumerable: true,
          get: () => (active.includes(item) ? item.ref() : undefined),
        })
    const show = (item: Region) => store.publish({ name: item.name }, item.view())
    let status: "cold" | "live" | "detached" = "cold"

    function open({ state, data }: Snapshot, change?: Change) {
      if (status === "detached") status = "cold"
      active = all.get(state) ?? []
      for (const item of active) {
        item.open((data as Data)[item.name]!, change)
        show(item)
      }
    }
    // A stopped session can start again, as when React shows a hidden tree. Its handles cannot.
    const resume = () => status === "detached" && open(host.get())
    // A cold start primes the selected jobs only when observed. A move gathers
    // them in a private schedule first, so a failed sibling leaves no changes.
    function prepare(step: Step, schedule?: Schedule) {
      const moves = decided.get(step)
      for (const item of all.get(step.state) ?? []) {
        const state = (step.data as Data)[item.name]!
        if (schedule && step.kind === "stay" && state === item.get()) continue
        const move = moves?.get(item.name)
        item.prepare(move?.state === state ? move.step : { kind: "enter", ...state }, schedule)
      }
    }
    function leave(kind: Leave, commit: Commit) {
      for (const item of active) {
        item.leave(kind, commit)
        if (kind === "enter") store.publish({ name: item.name }, undefined)
      }
      if (kind !== "enter") status = kind === "stop" ? "detached" : "cold"
    }

    function move(step: Step, { commit, mail }: Change) {
      const { kind } = step
      const moves = decided.get(step)
      // An automatic exit may also re-enter this same site. The selection
      // belongs to the new visit, never to the one about to close.
      const departing = kind === "enter" && moves ? { ...commit, schedule: none } : commit
      for (const item of active) {
        const move = moves?.get(item.name)
        const state = kind === "enter" ? move?.state : (step.data as Data)[item.name]!
        if (!state || state === item.get()) continue
        // A parent replacement starts a fresh visit in just that region.
        item.move(
          move?.state === state
            ? move
            : {
                step: { status: "accepted", kind: "enter", ...state, outputs: [] },
                state,
                event: mail.event,
              },
          { commit: departing, mail },
        )
        if (kind === "stay") show(item)
      }
      if (kind === "enter") {
        leave(kind, commit)
        open(step, { commit, mail: { event: mail.event } })
      }
    }
    if (host.entry) open(host.entry)

    const result: Regional = {
      prepare(step, schedule) {
        work?.prepare?.(step, schedule)
        prepare(step, schedule)
      },
      regions: { work, open, move, leave },
      start(state) {
        resume()
        if (host.entry && status === "cold") {
          prepare({ kind: "enter", ...state })
          status = "live"
        }
        work?.start(state)
        for (const item of active) item.start()
      },
      interrupt() {
        work?.interrupt()
        for (const item of active) item.interrupt()
      },
      release(step, mail: Post | undefined) {
        const commit: Commit = { schedule: new Map(), aborts: [], tells: [] }
        if (mail) {
          resume()
          if (!host.owner?.terminal(step)) prepare(step, commit.schedule)
        }
        if (work) commit.aborts.push(work.release(step, mail))
        if (step.kind === "stop" || step.kind === "pause") leave(step.kind, commit)
        else move(step, { commit, mail: mail! })
        return () => {
          for (const abort of commit.aborts) abort()
          for (const tell of commit.tells) tell()
          mail?.settle?.()
        }
      },
    }
    return result
  }
}
