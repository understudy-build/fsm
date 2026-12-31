import type { Services } from "./activity.js"
import type { Flow } from "./automatic.js"
import { alias, bound as remember, heed, moved, region as follow } from "./journal.js"
import type { Commit, Host, Work } from "./lifetime.js"
import {
  bare,
  bind,
  cancelled,
  internals,
  invalid,
  rawBrowser,
  runtime,
  stopped,
  type Event,
  type Snapshot,
} from "./model.js"
import { decided, jobs, landed, tree, type Branch, type Handles, type Working } from "./nodes.js"
import { expose, observers, sent } from "./ref.js"
import type { Data, Member, Move, Site } from "./region.js"
import { origins } from "./schedule.js"
import type { Mail, Moment } from "./send.js"
import { render, views } from "./view.js"

declare const process: { env: { NODE_ENV?: string } }

type Mount = NonNullable<Flow["mount"]>
/** The part of a message that the work of a region may read. */
type Part = {
  readonly event?: Event | undefined
  readonly request?: Mail["request"]
  readonly origin?: Mail["origin"] | undefined
  readonly idle?: boolean | undefined
  /** Every signal of the tree aborts before a subscriber of any region hears of the step. */
  readonly tells?: (() => void)[]
}
type RegionHost = Omit<Host, "send" | "entry"> & {
  entry?: Host["entry"]
  send: (mail: Mail) => { status: string }
  /** The parent preview already contains every nested decision. */
  preview?: (event: Event) => Move | undefined
}
/** Regions open with the state that runs them, which can be before anyone subscribes. */
type Regional = Work & { open?(state: Snapshot): void }

const ignored = Object.freeze({ status: "ignored" } as const)
const stale = Object.freeze({ status: "stale" } as const)
const none = new Map<never, never>()

function unused({ tasks, watch, children, resources }: Services) {
  if (
    (rawBrowser ? "production" : process.env.NODE_ENV) !== "production" &&
    Object.keys({ ...tasks, ...watch, ...children, ...resources }).length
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
  const { report, notify, session, Inbox, cursor, receipt, waiting, running, opts } = host
  const handles: Handles = Object.create(bare)
  const internal = internals(model)
  let current: ReturnType<typeof visit> | undefined
  // Only a new visit may act on its entry. Resuming the same snapshot must not replay it.
  let initial: Snapshot | undefined
  if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
    follow(handles, { parent: host.handles, name, model, get: () => current!.app.get() })
  const control = host.control?.child(name, {
    edges: model.edges,
    read: () => (current?.app[observers].lifetime ? current.ref : undefined),
  })
  const inner: RegionHost = {
    owner: undefined,
    opts: { ...services, clock: opts?.clock },
    handles,
    session,
    Inbox,
    cursor,
    receipt,
    control,
    report,
    notify,
    get: () => current!.app.get(),
    internal,
    waiting,
    running,
    preview,
    send(mail) {
      const { event } = mail
      return host.send(
        internal.has(event.type)
          ? { ...mail, event: { ...event, type: name + "." + event.type } }
          : mail,
      )
    },
  }
  const start = (model[runtime].mount ?? model.plans[0]?.[runtime]) as Mount | undefined
  const work = start?.(model.plans, inner as unknown as Host) as Regional | undefined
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
    const inbox = new Inbox()
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") heed(handles, inbox)
    let subscribers: Set<{ readonly listener: (state: Snapshot) => void }> | undefined
    let actions: object | undefined
    let view: ReturnType<typeof render> & { children?: object | undefined }
    let seen: Snapshot | undefined
    function deliver(moment: Mail) {
      const step = host.send({
        event: moment.event,
        accept: () => !!inbox.lifetime && (!moment.actions || moment.actions === actions),
        origin: {
          inbox,
          moment,
          end: (step) => void inbox.trace(step, moment),
          settle() {
            if (!moment.step) inbox.trace(ignored, moment)
          },
        },
      })
      return "state" in step ? moment.step! : step
    }

    function bound() {
      // The region can move on while a caller still holds these methods.
      const from = state.state
      const current: object = model[bind](state, {
        internal,
        send(event, routes) {
          const request = routes && model[runtime].open?.(routes, { from, receipt })
          const mail = { event, actions: current, request, cursor: cursor(inbox) }
          return sent(current === actions ? deliver(mail) : inbox.trace(stale, mail), mail)
        },
      })
      if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
        remember(handles, current)
      return current
    }

    // The scheduler outlives this handle. Pin its descendants to their last
    // visits on close, before that same scheduler can open new ones.
    let refs = handles
    const nested = !!work?.open
    const children: Handles = nested ? Object.create(bare) : handles
    if (nested) {
      for (const key of Object.keys(handles))
        Object.defineProperty(children, key, { enumerable: true, get: () => refs[key] })
      if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
        alias(children, handles)
    }
    const app = {
      [observers]: inbox,
      internal,
      children,
      get: () => state,
      view() {
        if (!inbox.lifetime) return view
        const send = (actions ??= bound())
        const children = handles[tree]?.views.get()
        if (seen !== state || view.send !== send || view.children !== children)
          view = render((seen = state), { send, children })
        return view
      },
      enqueue: deliver,
      subscribe(listener: (state: Snapshot) => void) {
        const entry = { listener }
        if (inbox.lifetime) (subscribers ??= new Set()).add(entry)
        return () => void subscribers?.delete(entry)
      },
    }
    const ref = expose(
      { can: (_: Snapshot, event: Event) => !!preview(event) } as never,
      app as never,
    )

    return {
      app,
      ref,
      move({ step, state: next, event }: Move, mail: Part) {
        const prev = state
        state = next
        if (step.kind === "enter") actions = undefined
        if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
          moved(handles, next, step.kind)
        const moment: Moment = mail.origin?.inbox === inbox ? mail.origin.moment : { event }
        inbox.place(step, moment)
        return () => {
          inbox.trace(step, moment)
          control?.onStep({ prev, event, step })
          if (subscribers)
            for (const entry of Array.from(subscribers))
              if (subscribers?.has(entry)) notify(entry.listener, state)
          if (control) for (const output of step.outputs) control.onOutput(output)
        }
      },
      cancel: (): undefined => void inbox.trace(cancelled),
      close() {
        app.view()
        if (nested) refs = { ...handles }
        inbox.lifetime = 0
        if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
          moved(handles, state, "close")
        return () => {
          inbox.trace(stopped)
          subscribers = undefined
        }
      },
      /** The part of a message that the work of this region may read. */
      own: (mail: Part, event: Event): Part => ({
        event,
        origin: mail.origin,
        request: mail.origin?.inbox === inbox ? mail.origin.moment.request : undefined,
      }),
    }
  }

  function open(state: Snapshot) {
    current = visit(state)
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
      moved(handles, state, "open")
  }

  // The root owns the commit. A region adds its work and its nested regions to the
  // same one, without starting another delivery.
  return {
    name,
    ref: () => current?.ref,
    view: () => current!.app.view(),
    get: () => current!.app.get(),
    open(state: Snapshot) {
      initial = origins.get(state)?.step
      open(state)
      work?.open?.(state)
    },
    enter(state: Snapshot, mail: Part): Commit {
      const commit = work?.prepare(
        { ...(origins.get(state)?.step ?? state), kind: "enter" },
        { ...mail, fresh: true },
      )
      return (after) => {
        open(state)
        commit?.(after)
      }
    },
    move(move: Move, mail: Part): Commit {
      const own = current!.own(mail, move.event)
      const commit = work?.prepare(move.step, {
        ...own,
        idle: mail.idle,
        tells: mail.tells,
      } as Part)
      return (after) => {
        commit?.(after)
        mail.tells!.push(current!.move(move, mail))
      }
    },
    leave(kind: "leave" | "pause" | "stop", mail: Part): Commit {
      const commit = work?.prepare({ kind, ...current!.app.get() }, { tells: mail.tells } as Part)
      return (after) => {
        // A cleanup can start the work again, so end the waits before any of them runs.
        const tell = kind === "pause" ? current!.cancel() : current!.close()
        commit?.(after)
        if (tell) mail.tells!.push(tell)
      }
    },
    working: () => handles[jobs],
    adopt: (...args: Parameters<Working["adopt"]>) => handles[jobs]?.adopt(...args),
    prime() {
      work?.prime?.(initial ?? current!.app.get())
      initial = undefined
    },
    start: () => work?.start(current!.app.get()),
    interrupt() {
      work?.interrupt()
      current!.cancel()
    },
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
        value: {
          clock: opts?.clock,
          views: views(handles),
          branches: () => none,
          phase: () => "settled",
        } satisfies Branch,
      })
    const store = handles[tree]!.views
    let active: Region[] = []
    for (const [, group] of all)
      for (const item of group)
        Object.defineProperty(handles, item.name, {
          enumerable: true,
          get: () => (active === group ? item.ref() : undefined),
        })
    const show = (item: Region) => store.publish({ name: item.name }, item.view())
    let status: "cold" | "live" | "detached" = "cold"

    function open({ state, data }: Snapshot) {
      if (status === "detached") status = "cold"
      active = all.get(state) ?? []
      for (const item of active) {
        item.open((data as Data)[item.name]!)
        show(item)
      }
    }
    // A stopped session can start again, as when React shows a hidden tree. Its handles cannot.
    const resume = () => status === "detached" && open(host.get())
    if (host.entry) open(host.entry)

    // An observed start selects the work of every region before any service starts. A commit
    // prepares all of it first, so a failed sibling leaves no changes.
    function prime(state: Snapshot) {
      work?.prime?.(state)
      for (const item of active) item.prime()
    }
    const own = handles[jobs]
    const working: Working = {
      clock: opts?.clock,
      active: host.running,
      each: (visit) => own?.each(visit),
      regions: () =>
        active.flatMap(({ name, working }) => {
          const below = working()
          return below ? [[name, below] as const] : []
        }),
      adopt(saved, step) {
        // The work of an actor adopts its own save. Only that of a region waits for this call.
        if (!host.entry) own?.adopt(saved, step)
        const { regions = {} } = saved
        for (const { name, adopt, get } of active) {
          const at = (saved.data as Data | undefined)?.[name]
          const origin = origins.get(get())
          // A rule can replace a region, or enter this state again. That makes other snapshots.
          if (at && origin?.from === at && Object.hasOwn(regions, name))
            adopt({ ...regions[name], ...at }, origin.step)
        }
      },
    }
    Object.defineProperty(handles, jobs, { value: working })
    if (host.entry && opts?.restore) working.adopt(opts.restore, host.entry)
    const result: Regional = {
      open,
      prime,
      start(state) {
        resume()
        const first = host.entry && status === "cold"
        if (first) {
          prime(state)
          status = "live"
        }
        work?.start(state)
        for (const item of active) item.start()
        if (first) working.hooks?.forEach((tell) => tell())
      },
      interrupt() {
        work?.interrupt()
        for (const item of active) item.interrupt()
      },
      prepare(step, options) {
        const outer: Part = options ?? {}
        const mail: Part = { ...outer, tells: outer.tells ?? [] }
        const { kind } = step
        const { event } = mail
        if (event) resume()
        const idle = mail.idle || !!host.owner?.terminal(step)
        const moves = decided.get(step)
        const parts: (Commit | undefined)[] = [work?.prepare(step, options)]
        const hide = (item: Region) => store.publish({ name: item.name }, undefined)
        if (kind === "leave" || kind === "pause" || kind === "stop") {
          for (const item of active)
            parts.push(item.leave(kind, mail), () => kind === "leave" && hide(item))
          if (kind !== "leave")
            parts.push(() => void (status = kind === "stop" ? "detached" : "cold"))
        } else {
          const data = step.data as Data
          const leaving = kind === "enter"
          // Most steps move a few of many regions.
          const changed =
            !leaving && moves && landed.get(moves) === data
              ? active.filter(({ name }) => moves.has(name))
              : active
          for (const item of changed) {
            const move = moves?.get(item.name)
            const state = leaving ? move?.state : data[item.name]!
            if (!state || state === item.get()) continue
            parts.push(
              item.move(
                move?.state === state
                  ? move
                  : // A parent replacement starts a fresh visit in just that region.
                    {
                      step: { status: "accepted", kind: "enter", ...state, outputs: [] },
                      state,
                      event: event!,
                    },
                // An automatic exit can enter this same site again. The next work belongs to
                // the new visit, never to the one about to close.
                { ...mail, idle: idle || leaving },
              ),
            )
            if (!leaving) parts.push(() => show(item))
          }
          if (leaving) {
            const entering = all.get(step.state) ?? []
            for (const item of active) parts.push(item.leave("leave", mail), () => hide(item))
            parts.push(() => void (active = entering))
            for (const item of entering)
              parts.push(item.enter(data[item.name]!, { event, idle, tells: mail.tells! }), () =>
                show(item),
              )
          }
        }
        return (after) => {
          for (const part of parts) part?.(after)
          if (outer.tells) return
          after.push(...mail.tells!)
          if (outer.origin) after.push(outer.origin.settle)
        }
      },
    }
    return result
  }
}
