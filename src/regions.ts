import { selectKeys, type Plan, type Services } from "./activity.js"
import { sent } from "./actor.js"
import type { Flow } from "./automatic.js"
import { bound as remember, heed, moved, region as follow } from "./journal.js"
import type { Host, Reply, Work } from "./lifetime.js"
import { bind, invalid, rawBrowser, runtime, stopped, type Event, type Snapshot } from "./model.js"
import type { Data, Member, Move, Moves, Site } from "./parallel.js"
import { expose, observers } from "./ref.js"
import type { Call, Moment, Sending, Waiter } from "./send.js"
import { tree, type Handles } from "./tree.js"
import { render, views } from "./view.js"

declare const process: { env: { NODE_ENV?: string } }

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
type RegionHost = Omit<Host, "send"> & {
  send: (mail: Post) => { status: string }
  /** Whether the machines around this region would take the event too. */
  can?: (event: Event) => boolean
}
type RegionWork = Work & { check?: (state: Snapshot) => void }

const ignored = Object.freeze({ status: "ignored" } as const)
const stale = Object.freeze({ status: "stale" } as const)
const none = new Map<never, never>()
// The regions behind a commit, by the data it started from. The state itself stays plain data.
export const decided = new WeakMap<Data, Moves>()

// Every region of a commit has to pass its guards and keys before one of them gives up work.
function probe(plans: readonly Plan[], { state, data }: Snapshot) {
  for (const plan of plans) {
    if ("members" in plan || (plan.keep ? !plan.keep(state) : plan.state !== state)) continue
    if (plan.when && !plan.when(data)) continue
    plan.key?.(data)
    if ("keys" in plan && plan.keys) selectKeys(plan.keys, data)
  }
}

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
  const { report, notify, session, queue, listeners, opts } = host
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
    // Nested regions open with their region.
    entry: { state: "" },
    opts: { ...services, clock: opts?.clock },
    handles,
    session,
    control,
    report,
    notify,
    get: () => current!.app.get(),
    internal,
    queue,
    listeners,
    can,
    send(mail) {
      // Keep the envelope: it tells which nested region is waiting for this step.
      if (internal.has(mail.event.type))
        mail.event = { ...mail.event, type: name + "." + mail.event.type }
      return host.send(mail)
    },
  }
  const start = (model[runtime].mount ?? model.plans[0]?.[runtime]) as Mount | undefined
  const work: RegionWork | undefined = start?.(model.plans, inner as unknown as Host)
  if (!work) unused(services)

  function can(event: Event) {
    const { [event.type]: choose } = site.events
    const result = choose?.(host.get().data as Data, event.data)
    return (
      result?.status === "accepted" && result.moves.has(name) && (host.can ? host.can(event) : true)
    )
  }

  /** One stay in the parent state. A handle to an earlier one reads its last state and sends nothing. */
  function visit(state: Snapshot) {
    const waiters = new Set<Waiter>()
    if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production") heed(handles, waiters)
    const subscribers = new Set<(state: Snapshot) => void>()
    let open = true
    let actions: object | undefined
    let view: ReturnType<typeof render> & { children?: object | undefined }
    let seen: Snapshot | undefined
    // The record that waitFor follows. It lasts as long as the code that made a send.
    let last: Moment | null = null

    function trace<A extends NonNullable<Moment["step"]>>(step: A, moment: Moment = {}) {
      if (last && !moment.step) last = last.next = moment
      moment.step = step
      if (!("state" in step)) moment.request?.end(step)
      for (const waiter of waiters) waiter(step, moment)
      return step
    }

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
          const request = routes && model[runtime].open?.(routes, state.state)
          const moment: Sending = { event, request, waiters }
          if (!last) {
            last = {}
            queueMicrotask(() => {
              if (last) last = last.next = null
            })
          }
          const owns = () => methods === actions
          return sent(owns() ? deliver(moment, owns) : trace(stale, moment), moment)
        },
      })
      if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
        remember(handles, methods)
      return methods
    }

    const app = {
      get [observers]() {
        return open ? waiters : undefined
      },
      internal,
      children: handles,
      get: () => state,
      view() {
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
    const ref = expose({ can: (_: Snapshot, event: Event) => can(event) } as never, app as never)

    return {
      app,
      ref,
      move({ step, state: next, event }: Move, mail: Post | undefined) {
        const prev = state
        state = next
        if (step.kind === "enter") actions = undefined
        if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
          moved(handles, next, step.kind)
        return () => {
          trace(step, waiters === mail?.moment?.waiters ? mail.moment : { event })
          control?.onStep({ prev, event, step })
          for (const listener of Array.from(subscribers))
            if (subscribers.has(listener)) notify(listener, state)
          if (control) for (const output of step.outputs) control.onOutput(output)
        }
      },
      close() {
        open = false
        if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
          moved(handles, state, "close")
        return () => {
          trace(stopped)
          subscribers.clear()
        }
      },
      /** The part of a message that the work of this region may read. */
      own: (mail: Post | undefined, event: Event): Post => ({
        ...(mail as Post),
        event,
        request: waiters === mail?.moment?.waiters ? mail.moment.request : undefined,
      }),
    }
  }

  return {
    name,
    /** The handle of the current stay, and its view. */
    ref: () => current?.ref,
    view: () => current!.app.view(),
    get: () => current!.app.get(),
    open(state: Snapshot) {
      current = visit(state)
      if ((rawBrowser ? "production" : process.env.NODE_ENV) !== "production")
        moved(handles, state, "open")
      work?.release({ kind: "enter", ...state })
    },
    check(state: Snapshot) {
      probe(model.plans, state)
      work?.check?.(state)
    },
    move(move: Move, mail: Post | undefined) {
      const own = current!.own(mail, move.event)
      return { abort: work?.release(move.step, own), tell: current!.move(move, mail) }
    },
    /** Leaving the parent state cancels the work, as leaving any state does. */
    close(kind: "enter" | "stop") {
      const abort = work?.release({ kind, ...current!.app.get() })
      return { abort, tell: current!.close() }
    },
    pause: () => work?.release({ kind: "pause", ...current!.app.get() }),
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
    const children: Record<string, Services | undefined> = { ...opts?.children }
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
    const work: RegionWork | undefined = start?.(rest, { ...session, opts: services })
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
    let detached = false

    function open({ state, data }: Snapshot) {
      detached = false
      active = all.get(state) ?? []
      for (const item of active) {
        item.open((data as Data)[item.name]!)
        show(item)
      }
    }
    // A stopped session can start again, as when React shows a hidden tree. Its handles cannot.
    const resume = () => detached && open(host.get())
    const check = ({ state, data }: Snapshot) => {
      for (const item of all.get(state) ?? []) item.check((data as Data)[item.name]!)
    }
    open(host.entry)

    return {
      check(state: Snapshot) {
        probe(rest, state)
        check(state)
      },
      start(state) {
        resume()
        work?.start(state)
        for (const item of active) item.start()
      },
      interrupt() {
        work?.interrupt()
        for (const item of active) item.interrupt()
      },
      release(step, mail: Post | undefined) {
        const aborts: ((() => void) | undefined)[] = []
        const tells: (() => void)[] = []
        const run = ({ abort, tell }: ReturnType<Region["close"]>) => {
          aborts.push(abort)
          tells.push(tell)
        }
        const { kind } = step
        if (kind === "pause" || kind === "stop") {
          aborts.push(work?.release(step))
          for (const item of active) {
            if (kind === "stop") run(item.close(kind))
            else aborts.push(item.pause())
          }
          detached ||= kind === "stop"
        } else {
          resume()
          // Only a decision of the regions can have left this entry for the event being handled.
          const from = host.get()
          const site = sites.get(from.state)
          const moves =
            mail && site?.events[mail.event.type] ? decided.get(from.data as Data) : undefined
          const next = step.data as Data
          const moved = new Map<Region, Move>()
          for (const item of active) {
            const move = moves?.get(item.name)
            const state = kind === "enter" ? move?.state : next[item.name]!
            if (!state || state === item.get()) continue
            // The parent row can also replace the snapshot of a region, which starts it again.
            moved.set(
              item,
              move?.state === state
                ? move
                : {
                    step: { status: "accepted", kind: "enter", ...state, outputs: [] },
                    state,
                    event: mail!.event,
                  },
            )
          }
          // A child closes on its exit, so no work can start there.
          if (mail && !host.owner?.terminal(step)) {
            if (kind === "enter") check(step)
            else for (const [item, { step }] of moved) item.check(step)
          }
          aborts.push(work?.release(step, mail))
          for (const [item, move] of moved) run(item.move(move, mail))
          if (kind === "enter") {
            for (const item of active) {
              run(item.close(kind))
              store.publish({ name: item.name }, undefined)
            }
            open(step)
          } else for (const item of moved.keys()) show(item)
        }
        return () => {
          for (const abort of aborts) abort?.()
          for (const tell of tells) tell()
          mail?.settle?.()
        }
      },
    }
  }
}
