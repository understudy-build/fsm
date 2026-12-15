import { expand } from "./graph.js"
import { manage } from "./lifetime.js"
import { lastActions, snapshot, views, descendants } from "./view.js"
import { capture, tree, type Branch, type Node } from "./tree.js"
import {
  observers,
  type Observable,
  open,
  stale,
  type ActorRef,
  type Key,
  type Options,
} from "./actor.js"
import {
  takeTask,
  reply,
  type CellValues,
  type Context,
  type ChildPlan,
  type ChildModel,
  type Services as Bound,
  type Keys,
  type Names,
} from "./activity.js"
import type { Delivery } from "./edge.js"
import type { MachineArgs } from "./binding.js"
import type { Machine } from "./machine.js"
import {
  invalid,
  type OutputOf,
  type Readable,
  type StateOf,
  type Tagged,
  type Untagged,
  type Variant,
} from "./model.js"
import { configure, host, type Groups, type Control, type Scope, type TasksOf } from "./work.js"

// Retain literal event names even in a contextually typed result mapper.
type Tag = "" | (string & {})
type Result = Tag | { readonly _tag: Tag }
type Done<S extends Tagged> = {
  [K in S["_tag"]]?: Result | ((state: Variant<S, K>) => Result)
}
type Reply<D> = D extends (...args: never[]) => infer V ? V : D
type Parent<E> = Pick<Scope<unknown, never>, typeof host | "signal"> & {
  readonly control?: Control | undefined
  readonly restore?: Node | undefined
  readonly send: (event: E) => void
}

/** Borrowed handles expose declared children at every depth. */
export interface ChildRef<S extends Tagged, E extends Tagged, T, out O extends Tagged, out R>
  extends ActorRef<S, E, T, O, R>, Observable<S> {
  readonly children: Children<T>
}
export type ChildOf<M> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? ChildRef<S, Exclude<E, { _tag: P }>, T, O, R>
    : never

export interface Child<M = unknown, D = unknown> {
  readonly kind: "child"
  readonly [expand]: (context: never) => void
  readonly model: M
  readonly done: D
}
type Members = Record<string, readonly [unknown, string]>
export interface Join<P extends Members = Members, D extends string = string> {
  readonly kind: "join"
  readonly [expand]: (context: never) => void
  readonly members: P
  readonly done: D
}
export type Results<P extends Members> = {
  readonly [N in keyof P]: Extract<StateOf<P[N][0]>, { _tag: P[N][1] }>
}
type Joined<Row> = {
  [N in Keys<Row, "join">]: Row[N] extends Join<infer P, infer D>
    ? {
        event: { readonly _tag: `${N}.done` } & Results<P>
        target: D
      }
    : never
}[Keys<Row, "join">]
export type Completions<Row> = [
  Row extends unknown ? Extract<Row[keyof Row & string], { readonly kind: "child" | "join" }> : never,
] extends [never]
  ? never
  : | Joined<Row>
    | {
        [N in Keys<Row, "child">]: Row[N] extends Child<infer M, infer D>
          ? {
              [K in keyof D & string]: {
                event: { readonly _tag: `${N}.done.${K}` } & Untagged<Extract<StateOf<M>, { _tag: K }>>
                target: D[K]
              }
            }[keyof D & string]
          : never
      }[Keys<Row, "child">]
export type DeclarationOf<T, N, Kind = Child> = {
  [F in keyof T]: N extends keyof T[F] ? Extract<T[F][N], Kind> : never
}[keyof T]
type RowJoins<Row, Except> = [Extract<Row[keyof Row & string], { readonly kind: "join" }>] extends [
  never,
]
  ? never
  : {
      [K in Exclude<keyof Row & string, Except>]: Row[K] extends Join<infer P, infer _D> ? P : never
    }[Exclude<keyof Row & string, Except>]
type Joins<T, Except = never> = { [F in keyof T]: RowJoins<T[F], Except> }[keyof T]
type JoinedNames<P> = P extends unknown ? keyof P & string : never
export type ChildNames<T, Except = never> = [
  Extract<CellValues<T>, { readonly kind: "child" | "join" }>,
] extends [never]
  ? never
  : Names<T, "child"> | JoinedNames<Joins<T, Except>>
type JoinedModel<P, N> = P extends Members ? (N extends keyof P ? P[N][0] : never) : never
export type Member<T, N> = DeclarationOf<T, N>["model"] | JoinedModel<Joins<T>, N>
export type Children<T> = {
  readonly [N in ChildNames<T>]?: ChildOf<Member<T, N>>
}
export type RowsOf<M> =
  M extends Machine<infer _S, infer _E, infer _O, infer _R, infer T, infer _I, infer _P> ? T : never
type Services<M, O = OutputOf<M>> = M extends unknown
  ? (keyof TasksOf<M> extends never ? {} : { readonly tasks: TasksOf<M> }) &
      ([O] extends [never] ? {} : { readonly onOutput: Delivery<Extract<O, Tagged>> }) &
      (RequiredChildren<RowsOf<M>> extends infer RC
        ? keyof RC extends never
          ? {}
          : { readonly children: RC }
        : never)
  : never
type RequiredChildren<T> = {
  readonly [N in ChildNames<T> as keyof Services<Member<T, N>> extends never ? never : N]: Services<
    Member<T, N>
  >
}
export type RequiredBindings<T> = Names<T> | keyof RequiredChildren<T>
type BindingsFor<R> = keyof R extends never ? { readonly children?: never } : { readonly children: R }
export type Bindings<T> = BindingsFor<RequiredChildren<T>>

export interface Slot<
  out A,
  E,
  Source extends object | Key = Tagged | Key,
  out Name extends string | undefined = string | undefined,
> {
  readonly as: Name
  (source: Source, scope: Parent<E>): void
  readonly get: (
    parent: Pick<Readable<Tagged>, "get">,
    ...keys: [Source] extends [Key] ? [key: Source] : [key?: Extract<Source, Key>]
  ) => A | undefined
}

/** Use as a state worker, a shared watch or a keyed worker. Each parent owns distinct sessions. */
export function slot<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
  Source extends object | Key = Tagged | Key,
  const Name extends string | undefined = undefined,
  const D extends Done<S> = {},
  const G extends Groups<S> = [],
  const K extends Key = Key,
>(
  model: Machine<S, E, O, R, T, I, P>,
  ...[settings]: MachineArgs<
    O,
    T,
    Options<S, E, O, R, T, G, K, S | ((source: Source) => NoInfer<S>)> & {
      /** Expose this child under children[name] in useMachine. */
      readonly as?: Name
      readonly done?: Done<S> & D & Record<Exclude<keyof D, S["_tag"]>, never>
    }
  >
): Slot<ChildRef<S, Exclude<E, { _tag: P }>, T, O, R>, Reply<D[keyof D]>, Source, Name> {
  type Public = Exclude<E, { _tag: P }>
  type Ref = ChildRef<S, Public, T, O, R>
  type Message = Reply<D[keyof D]>
  const parents = new WeakMap<Readable<Tagged>["get"], Map<Key | undefined, Ref>>()

  // A component may supply live callbacks without replacing the slot or its sessions.
  const bind = (options: typeof settings) => (source: Source, scope: Parent<Message>) => {
    const { [host]: parent, signal, control } = scope
    // All views of one session share its get function, including borrowed parents.
    const key: Key | undefined = typeof source === "object" ? undefined : source
    const active = parents.get(parent.get) ?? new Map<Key | undefined, Ref>()
    if (active.has(key)) invalid("This child is already active. Use a separate child slot.")
    const initial = options?.initial
    // Resolve the per-visit initializer before entering the ordinary session. Required
    // services and output handlers are checked at the slot() call site.
    const opts = {
      ...options,
      restore: scope.restore ?? options?.restore,
      initial: typeof initial === "function" ? initial(source) : initial,
      clock: options?.clock ?? parent.clock,
      get onStep() {
        return control?.onStep ?? options?.onStep
      },
      get onOutput() {
        return control?.onOutput ?? options?.onOutput
      },
      get onError() {
        return options?.onError ?? parent.report
      },
    } as unknown as Options<S, E, O, R, T, G, K>
    if (signal.aborted) return
    const current = () => active.get(key) === handle
    const app = open(model, { opts, control, child: { current, complete } })
    const name = options?.as
    const nested = descendants(app)
    let shown: object | undefined
    function show(state?: S) {
      if (name === undefined || !parent.store || (!state && !shown)) return
      const next = state && snapshot(state, { actions: app.at(state._tag)!, children: nested?.get() })
      // The parent publishes its commit after every departing child has closed.
      // An intermediate notification would expose siblings from the old visit.
      const notify = signal.aborted ? undefined : parent.notify
      parent.store.publish({ name, notify }, (previous) => {
        // Only the child that published a view can replace or remove it.
        const map = previous instanceof Map ? previous : undefined
        const entry = key !== undefined && map ? map.get(key) : previous
        if (entry !== shown) invalid(`Child "${name}" is already active`)
        shown = next
        if (key === undefined) return next
        const members = new Map(map)
        if (next) members.set(key, next)
        else members.delete(key)
        return members.size ? members : undefined
      })
    }
    function close() {
      if (!current()) return
      active.delete(key)
      if (!active.size) parents.delete(parent.get)
      signal.removeEventListener("abort", close)
      unlisten?.()
      app.stop()
      show()
    }
    function complete(state: S) {
      if (!current()) return
      if (!options?.done || !Object.hasOwn(options.done, state._tag)) return show(state)
      // The state tag selects the matching variant and its exact parent reply.
      const done = options.done[state._tag as keyof D] as Message | ((state: S) => Message)
      close()
      scope.send(typeof done === "function" ? done(state) : done)
    }
    const handle: Ref & { [lastActions]: typeof app.at } = {
      children: app.children,
      get: app.get,
      get [observers]() {
        return current() ? app[observers] : undefined
      },
      [lastActions]: app.at,
      at: (tag) => (current() ? app.at(tag) : undefined),
      can: (event) => current() && app.can(event),
      send: (event) => (current() ? app.send(event) : stale),
      subscribe: (listener) => (current() ? app.subscribe(listener) : () => {}),
    }
    const unlisten = nested?.listen(() => show(app.get()))
    parents.set(parent.get, active)
    active.set(key, handle)
    signal.addEventListener("abort", close, { once: true })
    try {
      app.start()
    } catch (error) {
      close()
      throw error
    }
  }

  return Object.assign(bind(settings), {
    [configure]: { settings, bind, views: settings?.as === undefined ? undefined : views },
    as: settings?.as as Name,
    get: (parent: Pick<Readable<Tagged>, "get">, key?: Key) => parents.get(parent.get)?.get(key),
  })
}

// Fail before any parent work starts, including for currently inactive descendants.
function validate(model: ChildModel, services: Bound | undefined) {
  const tasks = new Map<string, unknown>(Object.entries(services?.tasks ?? {}))
  const children = new Map(Object.entries(services?.children ?? {}))
  for (const plan of model.plans) {
    if (plan.kind === "task") {
      takeTask(tasks, plan.name)
      if (plan.release) takeTask(tasks, plan.release)
    } else if (plan.kind === "child") {
      for (const { model, name } of plan.members) {
        validate(model, children.get(name))
        children.delete(name)
      }
    }
  }
  if (tasks.size) invalid("Unknown task binding")
  if (children.size) invalid("Unknown child binding")
}

type RuntimeModel = Machine<Tagged, Tagged, Tagged, unknown, {}, unknown, never>
type ChildMember = { name: string; model: RuntimeModel; done: Record<string, string> }
const identity = (state: Tagged) => state

function install(member: ChildMember, bindings: Parameters<ChildPlan["bind"]>[0]) {
  const { name, model } = member
  const { children, handles, parent, control } = bindings
  const services = children?.get(name)
  children?.delete(name)
  if (!control) validate(model, services)
  const done: Record<string, (state: Tagged) => Tagged> = Object.fromEntries(
    Object.keys(member.done).map((exit) => [exit, identity]),
  )
  const run = slot(model, {
    ...(services as object),
    as: name,
    done,
    get onOutput() {
      return services?.onOutput as Delivery<Tagged>
    },
  })
  const read = () => run.get(parent)
  Object.defineProperty(handles, name, { enumerable: true, get: read })
  return (
    source: Tagged,
    scope: { signal: AbortSignal; send: (state: Tagged) => void; restore: Node | undefined },
  ) => {
    run(source, {
      [host]: parent,
      ...scope,
      control: control?.child(name, { edges: model.edges, read }),
    })
  }
}

function track(bindings: Parameters<ChildPlan["bind"]>[0]): Branch {
  const { handles, parent } = bindings
  const saved: Branch["saved"] = Object.assign(Object.create(null), parent.restore)
  const branch: Branch = {
    views: (parent.store ??= views()),
    saved,
  }
  bindings.release = (kind, stays) => {
    if (kind === "stop") branch.views.clear()
    for (const plan of parent.plans) {
      if (plan.kind !== "child" || (kind === "enter" && stays(plan.keeps))) continue
      for (const { name } of plan.members) {
        if (kind === "pause") {
          const child = handles[name]
          if (child) saved[name] = capture(child)
        } else delete saved[name]
      }
    }
  }
  Object.defineProperty(handles, tree, { value: branch })
  return branch
}

type Shape = {
  members: ChildMember[]
  targets: Record<string, string>
  finish: (results: Node["children"]) => Tagged
}

// A group expands once per row. Register each edge there, and bind one runner per owner.
function declare(build: (name: string) => Shape) {
  function register(context: Context) {
    const { name, state, flow, jobs, scope, resolve } = context
    const children = (flow.children ??= new Map())
    const owner = scope ?? register
    const { members, targets, finish } = build(name)
    const shared = children.get(members[0]!.name)
    const from = shared?.from ?? new Set<string>()
    for (const member of members) {
      const other = children.get(member.name)
      if (
        other &&
        (other.owner !== owner || other.name !== name || other.from !== from || from.has(state))
      )
        invalid("Conflicting child " + member.name)
      for (const exit of Object.keys(member.done))
        if (!member.model.states.includes(exit)) invalid("Unknown child state " + exit)
      children.set(member.name, { owner, name, from })
    }
    for (const [event, target] of Object.entries(targets)) {
      if (typeof target !== "string") invalid("Expected a parent destination")
      reply(context, { event, choice: target, owner: from })
    }
    from.add(state)
    if (shared) return
    const keeps = (tag: string) => (scope !== undefined || from.size > 1) && from.has(tag)
    jobs.push(
      Object.freeze({
        kind: "child",
        manage,
        name,
        // A saved completion must refer to the same destination as its private edge.
        members: resolve
          ? members.map((member) => ({
              ...member,
              done: Object.fromEntries(
                Object.entries(member.done).map(([exit, target]) => [exit, resolve(target)]),
              ),
            }))
          : members,
        from,
        keeps,
        replies: Object.freeze(Object.keys(targets)),
        bind(bindings) {
          const { saved } = bindings.handles[tree] ?? track(bindings)
          const workers = members.map((member) => ({ ...member, start: install(member, bindings) }))
          return {
            ...(keeps(state) ? { keep: keeps } : { state }),
            run(source, { signal, send }) {
              // Count every saved result before a synchronous launch can finish the join.
              const active = workers.filter(({ name, done }) => {
                const restore = saved[name]
                return !restore || !Object.hasOwn(done, restore.state._tag)
              })
              let remaining = active.length
              for (const { name, start } of active) {
                if (signal.aborted) break
                const restore = saved[name]
                delete saved[name]
                start(source, {
                  signal,
                  restore,
                  send(state) {
                    if (signal.aborted) return
                    const result = { state, children: {} }
                    if (--remaining) saved[name] = result
                    else {
                      // A queued reply can still fail in the parent's destination projector.
                      saved[name] = { ...result, pending: true }
                      send(finish(saved), () => {
                        saved[name] = result
                      })
                    }
                  },
                })
              }
            },
          }
        },
      }),
    )
  }
  return register
}

/** In a row, done maps child states to parent destinations. Bind services on the parent. */
export function child<
  S extends Tagged,
  E extends Tagged,
  O extends Tagged,
  R,
  T,
  I,
  P extends E["_tag"],
  M,
  const D extends Partial<Record<S["_tag"], string>> = {},
>(
  model: M & Machine<S, E, O, R, T, I, P>,
  options?: { readonly done: D & Record<Exclude<keyof D, S["_tag"]>, never> },
): Child<M, NoInfer<D>>
export function child(
  model: RuntimeModel,
  options?: { readonly done: Record<string, string> },
): unknown {
  const done = Object.freeze({ ...options?.done })
  const register = declare((name) => {
    const prefix = name + ".done."
    return {
      members: [{ name, model, done }],
      targets: Object.fromEntries(
        Object.entries(done).map(([exit, target]) => [prefix + exit, target]),
      ),
      finish(results) {
        const state = results[name]!.state
        return { ...state, _tag: prefix + state._tag }
      },
    }
  })
  return { kind: "child", model, done, [expand]: register }
}

type CheckMembers<P extends Members> = {
  [K in keyof P]: P[K][0] extends Machine<
    infer S,
    infer _E,
    infer _O,
    infer _R,
    infer _T,
    infer _I,
    infer _P
  >
    ? readonly [P[K][0], S["_tag"]]
    : never
}

/** Wait for each named child to reach its selected state, in any order. */
export function join<const P extends Members, const D extends string>(
  members: P &
    CheckMembers<NoInfer<P>> &
    (keyof P extends never ? never : "_tag" extends keyof P ? never : unknown),
  done: D,
): Join<P, D>
export function join(members: Record<string, readonly [RuntimeModel, string]>, done: string): unknown {
  const items = Object.entries(members).map(([name, [model, exit]]) => ({
    name,
    model,
    done: { [exit]: done },
  }))
  if (!items.length || Object.hasOwn(members, "_tag")) invalid("Expected named join members")
  const register = declare((name) => {
    const event = name + ".done"
    return {
      members: items,
      targets: { [event]: done },
      finish(results) {
        return Object.fromEntries([
          ["_tag", event],
          ...items.map(({ name }) => [name, results[name]!.state]),
        ]) as Tagged
      },
    }
  })
  return { kind: "join", members, done, [expand]: register }
}
