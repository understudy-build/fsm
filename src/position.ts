import type { ChildPlan, ChildModel } from "./activity.js"
import type { Key } from "./actor.js"
import type { ReasonsFor } from "./author.js"
import {
  choose,
  start,
  complete,
  terminal,
  type Branches,
  type Member as Owner,
  type Slot,
} from "./branches.js"
import {
  type Child,
  type ChildConditional,
  type Completions,
  type ChildKey,
  type ChildKeyed,
  type DeclarationOf,
  type TreeNames as ChildNames,
  type Join,
  type Member,
  type RowsOf,
  type RowTreeNames as DirectRowChildNames,
} from "./child.js"
import type { Send } from "./direct.js"
import type { Destinations } from "./edge.js"
import type { GroupCheck } from "./hierarchy.js"
import type { Job } from "./lifetime.js"
import type { AutoTable, Machine, Reach, RequiredEvents, Strict, StateName } from "./machine.js"
import {
  bind,
  invalid,
  startup,
  snapshot,
  trail,
  type Accepted,
  type Input,
  type Path,
  type Single,
  type Event,
  type Named,
  type Snapshot,
  type Variant,
} from "./model.js"
import { origins, select, type Runs } from "./select.js"
import { hold, jobs, tree, type Held, type Node, type Position } from "./tree.js"

type Prefixes<K extends string> = [Extract<K, `${string}.${string}`>] extends [never]
  ? never
  : K extends `${infer Head}.${infer Rest}`
    ? Head | `${Head}.${Prefixes<Rest>}`
    : never
type PublicOf<E extends Event, P extends string> = [P] extends [never] ? E : Exclude<E, { type: P }>

type RowChildNames<T, K extends string> = K extends keyof T ? DirectRowChildNames<T[K]> : never

// An owning exit closes the child before that row can acquire descendants.
type Exits<T, N extends string> = [ChildNames<RowsOf<Member<T, N>>>] extends [never]
  ? never
  : [DeclarationOf<T, N>] extends [never]
    ? { [K in keyof T]: JoinInfo<T[K], N>["exit"] }[keyof T] & string
    : keyof DeclarationOf<T, N>["done"] & string
type ChildValue<T, N extends string> =
  ChildKeyed<T, N> extends true
    ? ReadonlyMap<ChildKey<T, N>, TreeOf<Member<T, N>, never, Exits<T, N>>>
    : TreeOf<Member<T, N>, never, Exits<T, N>>

type CanCloseInPlace<T, K extends string, N extends string> = K extends keyof T
  ? N extends keyof T[K]
    ? T[K][N] extends Child<infer _M, infer D, infer _S, infer KBox, boolean>
      ? [KBox] extends [never]
        ? [keyof D & string] extends [never]
          ? false
          : [ReasonsFor<T, K, D[keyof D]>] extends [never]
            ? N extends RowChildNames<T, Destinations<D[keyof D], K>>
              ? true
              : false
            : true
        : false
      : false
    : false
  : false

type ChildSlot<T, K extends string, N extends string> =
  ChildConditional<T, N> extends true
    ? { readonly [P in N]?: ChildValue<T, N> | undefined }
    : CanCloseInPlace<T, K, N> extends true
      ? { readonly [P in N]?: ChildValue<T, N> | undefined }
      : { readonly [P in N]: ChildValue<T, N> }

type UnionToIntersection<U> = (U extends unknown ? (arg: U) => void : never) extends (
  arg: infer I,
) => void
  ? I
  : never

type ChildrenAt<T, K extends string, N = RowChildNames<T, K>> = [N] extends [never]
  ? {}
  : UnionToIntersection<N extends string ? ChildSlot<T, K, N> : never>

type JoinInfo<Row, N extends string> = {
  [J in keyof Row & string]: Row[J] extends Join<infer P, infer D>
    ? N extends keyof P
      ? { readonly exit: P[N][1]; readonly done: D }
      : never
    : never
}[keyof Row & string]

type DoneMapAt<T, K extends string, N extends string> = K extends keyof T
  ? N extends keyof T[K]
    ? T[K][N] extends Child<infer _M, infer D, infer _S, infer _K, boolean>
      ? D
      : {}
    : {}
  : {}

// Check only the entry row. A nested child can cause a further transition,
// so the caller must be ready for any state of that machine.
type ChildEntry<M> =
  M extends Machine<infer CS, infer _CE, infer _CO, infer _CR, infer CT, infer CI, infer _CP>
    ? Reach<AutoTable<CT>, StateName<CI> & CS["state"]> extends infer K extends string
      ? [RowChildNames<CT, K>] extends [never]
        ? K
        : CS["state"]
      : never
    : never

type Immediate<T, K extends string> = K extends keyof T
  ? {
      [N in keyof T[K] & string]: T[K][N] extends Child<
        infer M,
        infer D,
        infer _S,
        infer _K,
        boolean
      >
        ? [keyof D & ChildEntry<M>] extends [never]
          ? never
          : N
        : T[K][N] extends Join<infer P, infer _D>
          ? false extends {
              [J in keyof P]: P[J][1] extends ChildEntry<P[J][0]> ? true : false
            }[keyof P]
            ? never
            : N
          : never
    }[keyof T[K] & string]
  : never

// A startup reply can re-enter the same row, trigger another child or take
// an automatic edge. Let the caller narrow the observed state after a cascade.
type Settled<T, K extends string, Initial extends string = Reach<AutoTable<T>, K>> = [
  Immediate<T, Initial>,
] extends [never]
  ? Initial
  : keyof T & string

type MachineOutputs<M> =
  M extends Machine<infer _S, infer _E, infer CO, infer _R, infer CT, infer _I, infer _P>
    ? CO | DescendantOutputs<CT>
    : never
type DescendantOutputs<T, CN extends string = ChildNames<T>> = [CN] extends [never]
  ? never
  : MachineOutputs<Member<T, CN>>
type CompletionReasons<T, N = ChildNames<T>> = [N] extends [never]
  ? never
  : | {
        [K in keyof T & string]: ReasonsFor<T, K, Completions<T[K]>["target"]>
      }[keyof T & string]
    | (N extends string ? CompletionReasons<RowsOf<Member<T, N>>> : never)
type TreeAccepted<S extends Snapshot, O, T> = Accepted<S, O> & {
  readonly refusals: readonly CompletionReasons<T>[]
}
type ChildStepResult<
  CS extends Snapshot,
  CO,
  CR,
  CT,
  CE extends Event,
  CP extends string,
  Exit extends string,
> =
  | TreeNode<CS, CE, CO, CR, CT, CP, CS["state"], Exit>
  | (TreeAccepted<CS, CO | DescendantOutputs<CT>, CT> & {
      readonly position: TreeNode<CS, CE, CO, CR, CT, CP, CS["state"], Exit>
    })
  | { readonly status: "refused"; readonly reason: CR }

type ChildRes<T, N extends string> =
  Member<T, N> extends Machine<
    infer CS,
    infer CE,
    infer CO,
    infer CR,
    infer CT,
    infer _CI,
    infer CP
  >
    ? ChildStepResult<CS, CO, CR, CT, CE, CP, Exits<T, N>>
    : never

type ExtractNextState<Res> = Res extends {
  readonly status: "accepted"
  readonly position: { readonly state: infer K extends string }
}
  ? K
  : Res extends { readonly state: infer K extends string; readonly status?: never }
    ? K
    : never

type ExtractChildOutputs<Res> = Res extends {
  readonly status: "accepted"
  readonly outputs: readonly (infer O)[]
}
  ? O
  : never

type ExtractChildRefusal<Res> = Extract<Res, { readonly status: "refused" }>

type ToTreeStep<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  P extends E["type"],
  Exit extends string,
  Step,
  ExtraO = never,
  OnRefusal = never,
> = Step extends {
  readonly status: "accepted"
  readonly state: infer K extends S["state"]
  readonly kind: infer Kind
  readonly outputs: readonly (infer NO)[]
}
  ? [Immediate<T, K>] extends [never]
    ? TreeAccepted<Variant<S, K>, NO | ExtraO | DescendantOutputs<T>, T> & {
        readonly kind: Kind
        readonly position: TreeNode<S, E, O, R, T, P, K, Exit>
      }
    : TreeAccepted<S, O | ExtraO | DescendantOutputs<T>, T> & {
        readonly position: TreeNode<S, E, O, R, T, P, S["state"], Exit>
      }
  : [OnRefusal] extends [never]
    ? Step
    : OnRefusal

type SettleChild<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  P extends E["type"],
  Exit extends string,
  K extends S["state"],
  N extends string,
  Next extends string,
  Out,
  D = DoneMapAt<T, K, N>,
  Join = K extends keyof T ? JoinInfo<T[K], N> : never,
  Stay = TreeAccepted<Variant<S, K>, Out, T> & {
    readonly kind: "stay"
    readonly position: TreeNode<S, E, O, R, T, P, K, Exit>
  },
> = Next extends string
  ? Next extends keyof D
    ? ToTreeStep<S, E, O, R, T, P, Exit, Strict<S, K, D[Next], T>, Out, Stay>
    : [Join] extends [never]
      ? Stay
      : Join extends { readonly exit: Next; readonly done: infer Target }
        ? Stay | ToTreeStep<S, E, O, R, T, P, Exit, Strict<S, K, Target, T>, Out, Stay>
        : Stay
  : never

type TreeNext<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  P extends E["type"],
  K extends S["state"],
  Exit extends string,
  Row = T[K & keyof T],
  Pub extends Event = PublicOf<E, P>,
  Auto = AutoTable<T>,
> = {
  readonly [J in RequiredEvents<Row> & Pub["type"]]: Send<
    T,
    Row[J & keyof Row],
    Named<Pub, J>,
    ToTreeStep<S, E, O, R, T, P, Exit, Strict<S, K, Row[J & keyof Row], T, Auto>>,
    K
  >
}

type SingleChildNames<T, K extends string> = {
  [N in RowChildNames<T, K>]: ChildKeyed<T, N> extends true ? never : N
}[RowChildNames<T, K>]

type KeyedChildNames<T, K extends string> = {
  [N in RowChildNames<T, K>]: ChildKeyed<T, N> extends true ? N : never
}[RowChildNames<T, K>]

type PresentNames<Ch, Names extends string> = {
  [N in Names & keyof Ch]: undefined extends Ch[N] ? never : N
}[Names & keyof Ch]

type AdvanceFn<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  P extends E["type"],
  K extends S["state"],
  Exit extends string,
> = {
  <
    Self extends { readonly children: object },
    N extends PresentNames<Self["children"], SingleChildNames<T, K>> & string,
    Res extends ChildRes<T, N>,
  >(
    this: Self,
    name: N & Single<N>,
    update: (child: NonNullable<Self["children"][N & keyof Self["children"]]>) => Res,
  ):
    | ExtractChildRefusal<Res>
    | SettleChild<S, E, O, R, T, P, Exit, K, N, ExtractNextState<Res>, ExtractChildOutputs<Res>>
  <
    Self extends { readonly children: object },
    N extends PresentNames<Self["children"], KeyedChildNames<T, K>> & string,
    Res extends ChildRes<T, N>,
  >(
    this: Self,
    name: N & Single<N>,
    options: {
      readonly key: ChildKey<T, N>
      readonly step: (child: TreeOf<Member<T, N>, never, Exits<T, N>>) => Res
    },
  ):
    | { readonly status: "missing" }
    | ExtractChildRefusal<Res>
    | SettleChild<S, E, O, R, T, P, Exit, K, N, ExtractNextState<Res>, ExtractChildOutputs<Res>>
}

type TreeCases<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  P extends E["type"],
  Exit extends string,
  Pub extends Event = PublicOf<E, P>,
  Auto = AutoTable<T>,
> = {
  [K in S["state"]]: {
    readonly next: TreeNext<S, E, O, R, T, P, K, Exit, T[K & keyof T], Pub, Auto>
  } & Variant<S, K> &
    (RowChildNames<T, K> extends infer RCN extends string
      ? [RCN] extends [never]
        ? { readonly children: {} }
        : K extends Exit
          ? { readonly children: { readonly [N in RCN]?: never } }
          : {
              readonly children: ChildrenAt<T, K, RCN>
              readonly advance: AdvanceFn<S, E, O, R, T, P, K, Exit>
            }
      : never)
}

type Matches<V, K extends string> = [Extract<keyof V & string, `${string}.${string}`>] extends [
  never,
]
  ? V[K & keyof V]
  : K extends keyof V
    ? V[K | Extract<keyof V & string, `${K}.${string}`>]
    : V[Extract<keyof V & string, `${K}.${string}`>]

type NarrowChild<V, N extends string, T> = {
  [K in keyof V & string]: N extends RowChildNames<T, K>
    ? V[K] & { readonly children: { readonly [P in N]: ChildValue<T, N> } }
    : never
}[keyof V & string]

interface TreeBaseMethods<
  V,
  S extends Snapshot,
  Names extends string = (keyof V & string) | Prefixes<keyof V & string>,
> {
  is<K extends Names>(state: K & Single<K>): this is Matches<V, K>
  is(state: Names): boolean
  is<G extends GroupCheck<S["state"]>>(
    group: G & Single<G>,
  ): this is V[G["names"][number] & keyof V]
  is(group: GroupCheck<S["state"]>): boolean
}

type TreeMethods<V, T, S extends Snapshot, CN extends string = ChildNames<T>> = [CN] extends [never]
  ? TreeBaseMethods<V, S>
  : TreeBaseMethods<V, S> & {
      hasChild<N extends CN>(name: N & Single<N>): this is NarrowChild<V, N, T>
      hasChild(name: CN): boolean
    }

type TreeNodeWith<V, T, S extends Snapshot, K extends S["state"]> = TreeMethods<V, T, S> &
  V[K & keyof V]

// Keep this named intersection intact when consumers export an inferred position.
export type TreeNode<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  P extends E["type"],
  K extends S["state"] = S["state"],
  Exit extends string = never,
> = TreeNodeWith<TreeCases<S, E, O, R, T, P, Exit>, T, S, K>

export type TreeOf<M, K extends string = never, Exit extends string = never> =
  M extends Machine<infer S, infer E, infer O, infer R, infer T, infer _I, infer P>
    ? TreeNode<S, E, O, R, T, P, [K] extends [never] ? S["state"] : K & S["state"], Exit>
    : never

export type TreePosition<M> = TreeOf<M>

type RuntimeModel = Machine<Snapshot, Event, unknown, unknown, {}, unknown, never> & ChildModel
type RuntimeContext = {
  readonly model: RuntimeModel
  readonly plans: readonly ChildPlan[]
  readonly owner?: Owner | undefined
  readonly internal: Set<string>
}
type RuntimeNode = Snapshot & {
  readonly children: Record<string, RuntimeNode | ReadonlyMap<Key, RuntimeNode>>
  readonly next: object
  readonly advance?: (name: string, update: Update | { key: Key; step: Update }) => unknown
  readonly is: (state: string | GroupCheck<string>) => boolean
  readonly hasChild?: (name: string) => boolean
}
type Step = Accepted<Snapshot, unknown> & Path
type TreeStep = Step & { position: RuntimeNode; refusals: readonly unknown[] }
type Update = (
  child: RuntimeNode,
) => RuntimeNode | TreeStep | { status: "refused"; reason: unknown }

function create(
  model: RuntimeModel,
  options: {
    owner?: Owner
    initial?: Input<Snapshot> | undefined
    restore?: Node | undefined
  } = {},
) {
  const { owner, initial, restore } = options
  const ctx = {
    model,
    owner,
    plans: model.plans.filter((plan) => plan.kind === "child"),
    internal: new Set<string>(model.internal),
  }
  const entry = model[startup](restore ?? initial) as Path &
    Snapshot & { outputs?: readonly unknown[] }
  const { [trail]: path } = entry
  const step: Step = {
    outputs: [],
    kind: "stay",
    ...entry,
    status: "accepted",
    ...(path && { [trail]: path }),
  }
  return settle(ctx, { step, restore, work: restore })
}

/** The saved work that a step leaves running. There is no clock here, so a session starts the rest. */
function carry(
  model: Pick<RuntimeModel, "plans">,
  {
    step,
    saved,
    from,
    input,
  }: {
    step: Path & Snapshot & { readonly kind?: string }
    saved: Held
    from: Snapshot
    input?: boolean | undefined
  },
): Held {
  const plans = model.plans.filter((plan) => plan.kind !== "child" && plan.kind !== "parallel")
  // Tell of each run whether it ran before the step.
  const held = (step: Snapshot, previous?: Runs<Job, boolean>) =>
    select<Job, boolean>(plans, {
      step,
      previous,
      input: previous && input,
      open: () => !previous,
    })
  const names = new Set<string>()
  for (const [plan, family] of held(step, held(snapshot(from))))
    for (const kept of family.values()) if (kept) names.add(plan.name)
  const at = ({ data }: Snapshot, name: string) =>
    (data as Readonly<Record<string, Snapshot>> | undefined)?.[name]
  const regions: Record<string, Held> = Object.create(null)
  if (step.kind !== "enter")
    for (const plan of model.plans) {
      if (plan.kind !== "parallel" || !plan.from.has(step.state)) continue
      for (const { name, model } of plan.members) {
        const below = saved.regions && Object.hasOwn(saved.regions, name) && saved.regions[name]
        const [was, now] = [at(from, name), at(step, name)]
        if (!below || !was || !now) continue
        const origin = origins.get(now)
        if (now === was) regions[name] = below
        else if (origin?.from === was) {
          const kept = carry(model, { step: origin.step, saved: below, from: was, input })
          if (kept.work ?? kept.regions) regions[name] = kept
        }
      }
    }
  return hold({ work: (saved.work ?? []).filter(({ name }) => names.has(name)), regions })
}

const empty: Branches<RuntimeNode> = new Map()
const noChildren = Object.freeze(Object.create(null)) as RuntimeNode["children"]

type Change = { work?: Held | undefined } & (
  | {
      step: Step
      /** The state before the step. A new position has none. */
      from?: Snapshot
      previous?: Branches<RuntimeNode>
      restore?: Node | undefined
    }
  | {
      state: Snapshot
      previous: Branches<RuntimeNode>
      event: Event
      slot: Slot<RuntimeNode>
      child: TreeStep | undefined
    }
)

// A child exit is committed before the parent sees its reply. A refusal leaves
// the parent and its remaining slots alone, even during startup cascades.
function settle(ctx: RuntimeContext, change: Change): TreeStep {
  let { work } = change
  let branches = change.previous ?? empty
  let state: Snapshot
  let kind: Step["kind"] = "step" in change && !change.from ? "enter" : "stay"
  let event: Event | undefined
  let completing: Slot<RuntimeNode> | undefined
  const outputs: unknown[] = []
  const refusals: unknown[] = []

  function apply(step: Step, options: { from?: Snapshot; input?: boolean; restore?: Node } = {}) {
    const { restore, from = restore, input } = options
    const closed = ctx.owner && terminal(ctx.owner, step)
    if (step.kind === "enter") kind = "enter"
    outputs.push(...step.outputs)
    if (work && from)
      work = closed ? undefined : carry(ctx.model, { step, saved: work, from, input })
    branches =
      !ctx.plans.length || closed
        ? empty
        : choose(
            ctx.plans,
            restore ? { step, restore: restore.children } : { step, previous: branches },
          )
    return snapshot<Snapshot>(step)
  }

  if ("step" in change) {
    const { step, from, restore } = change
    state = apply(step, { ...(from && { from, input: true }), ...(restore && { restore }) })
  } else {
    state = change.state
    event = change.event
    completing = change.slot
    if (change.child) {
      outputs.push(...change.child.outputs)
      refusals.push(...change.child.refusals)
    }
  }
  for (let replies = 0; branches.size;) {
    if (event) {
      if (++replies > 10_000) invalid("Exceeded maximum pure tree settlement steps")
      const result = ctx.model.attempt(state, event)
      if (result.status === "accepted") state = apply(result, { from: state })
      else if (result.status === "refused") {
        if (completing?.child.saved)
          completing.child = { saved: { ...completing.child.saved, completion: "refused" } }
        refusals.push(result.reason)
      }
      event = undefined
      completing = undefined
    }
    start(branches, {
      plans: ctx.plans,
      ready: () => !event,
      launch(slot, plan) {
        const child = create(slot.member.model as RuntimeModel, {
          owner: slot.member,
          restore: slot.child.saved,
        })
        outputs.push(...child.outputs)
        refusals.push(...child.refusals)
        if (terminal(slot.member, child)) {
          event = complete(slot, { plan, family: branches.get(plan)!, state: snapshot(child) })
          completing = slot
        } else slot.child = { active: child.position }
      },
    })
    if (!event) break
  }
  return Object.freeze({
    status: "accepted",
    ...state,
    outputs,
    refusals,
    kind,
    position: makeNode(ctx, { state, branches, work }),
  })
}

function makeNode(
  ctx: RuntimeContext,
  placed: { state: Snapshot; branches: Branches<RuntimeNode>; work: Held | undefined },
): RuntimeNode {
  const { state, branches, work } = placed
  const { model, internal } = ctx
  const children: RuntimeNode["children"] = branches.size ? Object.create(null) : noChildren
  for (const [plan, family] of branches) {
    if (plan.keys) {
      const items = new Map<Key, RuntimeNode>()
      for (const {
        id,
        child: { active },
      } of family.values())
        if (active) items.set(id!, active)
      children[plan.members[0]!.name] = items
    } else {
      for (const {
        member,
        child: { active },
      } of family.values())
        if (active) children[member.name] = active
    }
  }
  const next = model[bind](state, {
    internal,
    send(event) {
      const step = model.attempt(state, event)
      return step.status === "accepted"
        ? settle(ctx, { step, from: state, previous: branches, work })
        : step
    },
  })

  function advance(name: string, arg: Update | { key: Key; step: Update }) {
    for (const [plan, family] of branches) {
      const member = plan.members.find((m) => m.name === name)
      if (!member) continue
      const key = typeof arg === "function" ? member : arg.key
      const slot = family.get(key)
      if (!slot?.child.active) {
        if (plan.keys) return Object.freeze({ status: "missing" })
        break
      }
      const result = (typeof arg === "function" ? arg : arg.step)(slot.child.active)
      if ("status" in result && result.status === "refused") return result
      const child = "status" in result ? result.position : result
      // Fork only the changed path. All retained visits are immutable to readers.
      const copy: Slot<RuntimeNode> = { ...slot, child: { active: child } }
      const updated = new Map(family).set(key, copy)
      const fork = new Map(branches).set(plan, updated)
      const event = terminal(member, child)
        ? complete(copy, { plan, family: updated, state: snapshot(child) })
        : undefined
      const step = "status" in result ? result : undefined
      if (event) return settle(ctx, { state, previous: fork, event, slot: copy, child: step, work })
      return Object.freeze({
        status: "accepted",
        kind: "stay",
        ...state,
        outputs: step?.outputs ?? [],
        refusals: step?.refusals ?? [],
        position: makeNode(ctx, { state, branches: fork, work }),
      })
    }
    invalid(`Child "${name}" is not active in "${state.state}"`)
  }

  function is(target: string | GroupCheck<string>) {
    return typeof target === "string"
      ? state.state === target || state.state.startsWith(target + ".")
      : target.matches(state)
  }
  const held = work && { [jobs]: work }
  if (!ctx.plans.length) return Object.freeze({ ...state, ...held, children, next, is })
  return Object.freeze({
    ...state,
    ...held,
    children: Object.freeze(children),
    next,
    is,
    advance,
    [tree]: branches,
    hasChild(name: string) {
      return Object.hasOwn(children, name)
    },
  })
}

/** Open an immutable pure-tree position for stepping a machine and its declared children. */
export function position<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
): TreeNode<S, E, O, R, T, P, Settled<T, StateName<I> & S["state"]> & S["state"]>
export function position<S extends Snapshot, E extends Event, O, R, T, I, P extends E["type"]>(
  model: Machine<S, E, O, R, T, I, P>,
  options: { readonly restore: NoInfer<Position<S, T>> | undefined },
): TreeNode<S, E, O, R, T, P, S["state"]>
export function position<
  S extends Snapshot,
  E extends Event,
  O,
  R,
  T,
  I,
  P extends E["type"],
  const Init extends Input<S>,
>(
  model: Machine<S, E, O, R, T, I, P>,
  initial: Init,
): TreeNode<S, E, O, R, T, P, Settled<T, StateName<Init> & S["state"]> & S["state"]>
export function position(
  model: object,
  arg?: Input<Snapshot> | { readonly restore?: Node | undefined },
): unknown {
  return create(
    model as RuntimeModel,
    arg && typeof arg === "object" && "restore" in arg
      ? { restore: arg.restore }
      : { initial: arg as Input<Snapshot> | undefined },
  ).position
}
