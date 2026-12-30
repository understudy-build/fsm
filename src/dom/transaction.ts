import type { Owner } from "./owner.js"

// Bindings are numbered in construction order. Producers (lists, branches
// and resources) prepare before the consumers they created.
type Step = () => void
// Retain the last committed string to avoid reading the DOM during preparation.
export type TextBinding = { node: Text; value: string }
// Keep text interleaved with other writes, including cleanup and property setters.
type Write = Step | Owner | { subscribe: Step } | { target: TextBinding; value: string }
// Store detached nodes directly so rollback needs no per-row closure.
type Undo = Step | Owner | { remove: () => void }
type Ref = (node: HTMLElement) => void
export type Binding = { order: number; root: Root; prepare: Step; retry?: Set<Binding> }
// Staging and first reads must share an identity even before anyone subscribes.
export type Signal<T> = {
  value: T
  version: number
  forEach(visit: (binding: Binding) => void): void
}

export class Slot<T> implements Signal<T> {
  readonly root = transaction().root
  value: T
  version = 0
  private bindings: Binding | Set<Binding> | undefined

  constructor(value: T) {
    this.value = value
  }

  get observed() {
    return this.bindings !== undefined
  }

  subscribe(binding: Binding) {
    // A row often has only one reader. Allocate a set on the second.
    const current = this.bindings
    if (!current) this.bindings = binding
    else if (current instanceof Set) current.add(binding)
    else if (current !== binding) this.bindings = new Set([current, binding])
  }

  unsubscribe(binding: Binding) {
    if (this.bindings === binding) this.bindings = undefined
    else if (this.bindings instanceof Set) {
      this.bindings.delete(binding)
      if (!this.bindings.size) this.bindings = undefined
    }
  }

  forEach(visit: (binding: Binding) => void) {
    if (this.bindings instanceof Set) this.bindings.forEach(visit)
    else if (this.bindings) visit(this.bindings)
  }
}
type Work = ReturnType<typeof plan>
type Job = {
  pending: Set<Binding>
  timer: ReturnType<typeof setTimeout>
  retries: number
  paused?: Work
}
export type Root = {
  pending: Set<Binding>
  closed: boolean
  failures: number
  /** The last group that failed to prepare, and who waits until none of it does. */
  failed?: Set<Binding>
  recovered?: Set<Step>
  job?: Job
}

const roots = new Set<Root>()
const fields = new Set<Step>()
let callbacks = new Set<Step>()
let batching = false
let current: Work | undefined

function plan(root: Root, background?: Set<Binding>) {
  const dirty = background ?? root.pending
  // The ordered queue snapshots the initial batch, including for a job
  // that receives more notifications during a yield. A new maximum order
  // cannot be a duplicate, even when earlier readers are in the heap.
  const ordered = [...dirty].sort((a, b) => a.order - b.order)
  let head = 0
  const heap: Binding[] = []
  // Build background membership incrementally. An urgent edit must never
  // have to index a large paused queue just to check for conflicts.
  const exclusive = !background && !root.job
  let seen = exclusive ? undefined : new Set(dirty)
  function add(binding: Binding) {
    const last = ordered[ordered.length - 1]
    if (!last || binding.order > last.order) {
      ordered.push(binding)
      seen?.add(binding)
      return
    }
    // An exclusive flush needs a set only for out-of-order readers.
    seen ??= new Set(ordered)
    if (seen.has(binding)) return
    seen.add(binding)
    let i = heap.length
    while (i > 0) {
      const parent = (i - 1) >>> 1
      if (heap[parent]!.order <= binding.order) break
      heap[i] = heap[parent]!
      i = parent
    }
    heap[i] = binding
  }
  function take() {
    const next = ordered[head]
    if (next && (!heap.length || next.order < heap[0]!.order)) {
      head++
      return next
    }
    const first = heap[0]!
    const last = heap.pop()!
    if (heap.length) {
      let i = 0
      while (true) {
        let child = i * 2 + 1
        if (child >= heap.length) break
        if (child + 1 < heap.length && heap[child + 1]!.order < heap[child]!.order) child++
        if (last.order <= heap[child]!.order) break
        heap[i] = heap[child]!
        i = child
      }
      heap[i] = last
    }
    return first
  }
  return {
    root,
    // Without a background job no other commit can touch renderer-owned
    // values between this preparation and its commit or rollback.
    exclusive,
    get seen() {
      return (seen ??= new Set(ordered))
    },
    reads: new Map<Signal<unknown>, number>(),
    staged: new Map<Signal<unknown>, unknown>(),
    memo: new Map<object, unknown>(),
    owners: new Set<Owner>(),
    add,
    take,
    get pending() {
      return head < ordered.length || heap.length > 0
    },
    parts: background ? ([] as Iterator<void>[]) : undefined,
    leaving: new Set<Owner>(),
    writes: [] as Write[],
    refs: [] as Ref[],
    elements: [] as HTMLElement[],
    effects: [] as Step[],
    discard: [] as Undo[],
    checks: [] as (() => boolean)[],
  }
}

export function transaction() {
  if (!current) throw new Error("Expected a DOM transaction")
  return current
}

function run(steps: (Undo | Write)[], errors: unknown[]) {
  for (const step of steps) {
    try {
      if (typeof step === "function") step()
      else if ("remove" in step) step.remove()
      else if ("subscribe" in step) step.subscribe()
      else if ("dispose" in step) step.dispose()
      else {
        step.target.node.data = step.value
        step.target.value = step.value
      }
    } catch (error) {
      errors.push(error)
    }
  }
}

// Keep registration order without allocating a closure for each element.
export function queueRef(ref: unknown, element: HTMLElement) {
  if (typeof ref !== "function") return
  const work = transaction()
  work.refs.push(ref as Ref)
  work.elements.push(element)
}

function attach({ root, refs, elements }: Work, errors: unknown[]) {
  for (let i = 0; i < refs.length && !root.closed; i++) {
    const ref = refs[i]!
    try {
      ref(elements[i]!)
    } catch (error) {
      errors.push(error)
    }
  }
}

function prepare(work: Work, deadline = Infinity) {
  const { root, parts } = work
  current = work
  try {
    while (true) {
      // Finish a producer's keyed rows before running dependent bindings.
      // Rendering one row can push a nested list onto the same stack.
      if (parts?.length) {
        const index = parts.length - 1
        if (parts[index]!.next().done) parts.splice(index, 1)
      } else if (work.pending) work.take().prepare()
      else break
      if (root.closed || roots.has(root)) return "stale"
      if (parts && (work.pending || parts.length) && performance.now() >= deadline) return "paused"
    }
    // A conditional read can precede its first committed subscription.
    if (!work.checks.every((check) => check())) return "stale"
    for (const [input, version] of work.reads) if (input.version !== version) return "stale"
    return root.closed || roots.has(root) ? "stale" : "ready"
  } finally {
    current = undefined
  }
}

function commit(work: Work, errors: unknown[]) {
  run(work.writes, errors)
  attach(work, errors)
  const { root } = work
  if (root.closed) return
  run(work.effects, errors)
  if (!root.recovered) return
  for (const binding of root.failed ?? []) if (binding.retry) return
  for (const step of root.recovered) callbacks.add(step)
  delete root.recovered
}

function interrupt(root: Root, errors: unknown[]) {
  const { job } = root
  if (!job?.paused) return
  const work = job.paused
  delete job.paused
  run(work.discard.reverse(), errors)
}

// Scan the urgent work, which is usually much smaller than the paused list.
// A new conditional reader of a staged cell must join the next preparation.
function conflicts(urgent: Work, paused: Work) {
  for (const binding of urgent.seen) if (paused.seen.has(binding)) return true
  for (const input of urgent.reads.keys()) if (paused.staged.has(input)) return true
  for (const input of urgent.staged.keys()) {
    if (paused.reads.has(input) || paused.staged.has(input)) return true
  }
  for (const scope of urgent.leaving) if (paused.owners.has(scope)) return true
  return false
}

function flush(root: Root, errors: unknown[]) {
  roots.delete(root)
  if (root.closed) return
  const dirty = root.pending
  const work = plan(root)
  root.pending = new Set()
  try {
    for (const binding of dirty) if (binding.retry) delete binding.retry
    if (prepare(work) === "ready") {
      const paused = root.job?.paused
      if (paused && conflicts(work, paused)) interrupt(root, errors)
      commit(work, errors)
      return
    }
    if (!root.closed) roots.add(root)
  } catch (error) {
    errors.push(error)
    root.failures++
    // Retry a failed group together, without blocking unrelated controls.
    for (const binding of dirty) binding.retry = dirty
    root.failed = dirty
  }
  if (roots.has(root)) for (const binding of dirty) root.pending.add(binding)
  run(work.discard.reverse(), errors)
}

// A refused edit can change the DOM without notifying a single binding. Wait
// for the outermost batch, including any updates triggered by refs and work.
export function restore(check: Step) {
  fields.add(check)
}

// Work scheduled during preparation belongs to that candidate. Elsewhere, wait
// for the batch.
function defer(queue: Step) {
  if (current) current.effects.push(queue)
  else batch(queue)
}

/** Run once after the batch, however often this step is queued in it. */
export function queueOnce(step: Step) {
  defer(() => callbacks.add(step))
}

// A failed update must not run a callback that expects its DOM.
export function queueCallback(root: Root, callback: Step) {
  queueSettled(root, {
    use(ok) {
      if (ok) callback()
    },
  })
}

type Settled = {
  readonly use: (ok: boolean) => void
  /** After a failure: the page has caught up. */
  readonly recovered?: Step
}

/** Say whether pending updates reached the DOM. Without a root there is nothing that can fail. */
export function queueSettled(root: Root | undefined, { use, recovered }: Settled) {
  defer(() => {
    const failures = root?.failures
    callbacks.add(() => {
      const ok = root?.failures === failures
      if (!ok && recovered) (root!.recovered ??= new Set()).add(recovered)
      use(ok)
    })
  })
}

function settle(errors: unknown[]) {
  let rounds = 0
  while (roots.size || fields.size) {
    if (++rounds > 100) {
      for (const root of roots) root.pending.clear()
      roots.clear()
      fields.clear()
      throw new Error("DOM updates did not settle")
    }
    if (!roots.size) {
      const checks = [...fields]
      fields.clear()
      run(checks, errors)
      continue
    }
    const ready = [...roots]
    roots.clear()
    for (const root of ready) flush(root, errors)
  }
}

/** Group synchronous renderer updates. Actor transitions remain immediate. */
export function batch<T>(work: () => T): T {
  if (batching) return work()
  batching = true
  const errors: unknown[] = []
  let value!: T
  try {
    try {
      value = work()
    } catch (error) {
      errors.push(error)
    }
    settle(errors)
    // Settle after each callback, so the next one also sees committed DOM.
    for (let rounds = 0; callbacks.size; rounds++) {
      if (rounds === 100) throw new Error("DOM callbacks did not settle")
      const ready = callbacks
      callbacks = new Set()
      for (const callback of ready) {
        run([callback], errors)
        settle(errors)
      }
    }
  } finally {
    callbacks = new Set()
    batching = false
  }
  report(errors)
  return value
}

function include(pending: Set<Binding>, binding: Binding) {
  if (binding.retry) {
    for (const other of binding.retry) pending.add(other)
  } else pending.add(binding)
}

export function invalidate(updates: Slot<unknown> | Binding[]) {
  batch(() => {
    updates.forEach((binding) => {
      const { root } = binding
      if (root.closed || (binding.retry && root.pending.has(binding))) return
      if (!root.pending.size) roots.add(root)
      include(root.pending, binding)
    })
    // Includes first reads without a committed subscription.
    if (updates instanceof Slot && updates.root.job?.paused?.reads.has(updates)) {
      const errors: unknown[] = []
      interrupt(updates.root, errors)
      report(errors)
    }
  })
}

export function shutdown(root: Root, close: Owner | undefined) {
  root.closed = true
  root.pending.clear()
  const errors: unknown[] = []
  interrupt(root, errors)
  if (close) run([close], errors)
  report(errors)
}

function report(errors: unknown[]) {
  if (errors.length === 1) throw errors[0]
  if (errors.length) throw new AggregateError(errors, "DOM update failed")
}

// Each mount gets one host task at a time. A timer lets input and paint run
// between slices, including on hosts without the browser Scheduler API.
function resume(root: Root) {
  const job = root.job!
  const work = job.paused ?? plan(root, job.pending)
  delete job.paused
  const errors: unknown[] = []
  let state: ReturnType<typeof prepare> | "failed"
  try {
    state = prepare(work, performance.now() + 5)
    if (state === "stale" && ++job.retries > 100) throw new Error("DOM updates did not settle")
  } catch (error) {
    errors.push(error)
    state = "failed"
  }
  if (state === "paused") job.paused = work
  if (state === "ready" || state === "failed") {
    // Independent inputs queued during a yield belong to the next turn.
    const retry = state === "failed" ? new Set<Binding>() : undefined
    for (const binding of job.pending) {
      if (!work.seen.has(binding)) continue
      job.pending.delete(binding)
      if (retry) {
        retry.add(binding)
        binding.retry = retry
      }
    }
    job.retries = 0
  }
  if (!root.closed && job.pending.size) job.timer = schedule(root)
  else delete root.job
  if (state === "ready") commit(work, errors)
  else if (state !== "paused") run(work.discard.reverse(), errors)
  report(errors)
}

function schedule(root: Root) {
  return setTimeout(() => batch(() => resume(root)), 0)
}

export function enqueue(binding: Binding) {
  const { root } = binding
  if (!root.job) root.job = { pending: new Set(), timer: schedule(root), retries: 0 }
  include(root.job.pending, binding)
  if (binding.retry) for (const other of binding.retry) delete other.retry
  if (root.job.paused?.seen.has(binding)) {
    const errors: unknown[] = []
    interrupt(root, errors)
    report(errors)
  }
}

export function cancel(binding: Binding) {
  const { root } = binding
  binding.retry?.delete(binding)
  if (!root.job?.pending.delete(binding) || root.job.pending.size) return
  clearTimeout(root.job.timer)
  delete root.job
}
