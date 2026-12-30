import { connect, type Source } from "../binding.js"
import { rawBrowser } from "../model.js"
import { change } from "./edit.js"
import { onDispose, owner, register, Owner } from "./owner.js"
import { content } from "./text.js"
import * as trace from "./trace.js"
import {
  type TextBinding,
  Slot,
  enqueue,
  cancel,
  invalidate,
  transaction,
  type Binding,
  type Signal,
} from "./transaction.js"

declare const process: { env: { NODE_ENV?: string } }

type Values = Map<() => unknown, unknown>
type Cell = Slot<unknown>
type Cells = Cell | [Cell, Cell] | Set<Cell> | undefined
type Inputs = {
  cells: Cells
  values?: Values
  item?: Cell | undefined
  row?: Signal<unknown>
  used?: boolean
  fresh?: Cell & { reserve: (reader: Binding) => void }
}
let reading: Inputs | undefined

// A row often reads just its item and one shared value. Allocate a
// set only when a third distinct dependency appears.
function collect(inputs: Inputs, input: Cell) {
  const cells = inputs.cells
  if (!cells) inputs.cells = input
  else if (cells instanceof Set) cells.add(input)
  else if (Array.isArray(cells)) {
    if (!cells.includes(input)) inputs.cells = new Set(cells).add(input)
  } else if (cells !== input) inputs.cells = [cells, input]
}

function record(inputs: Inputs, input: Cell) {
  collect(inputs, input)
  // Only a list commit can change its row. With no background work
  // there is no intervening commit to check for during preparation.
  if (input === inputs.item && transaction().exclusive) return
  const { reads } = transaction()
  if (!reads.has(input)) reads.set(input, input.version)
}

function track<T>(compute: () => T, inputs: Inputs = { cells: undefined }) {
  const outer = reading
  reading = inputs
  try {
    return { value: compute(), inputs }
  } finally {
    reading = outer
  }
}

function readSlot<T>(slot: Slot<T>) {
  const work = transaction()
  if (reading) record(reading, slot)
  return work.staged.has(slot) ? (work.staged.get(slot) as T) : slot.value
}

// A shared text selector reads its own row only if the expression needs it.
export function readItem() {
  if (!reading?.row) throw new Error("Read the item inside its row binding")
  const { row } = reading
  const work = transaction()
  reading.used = true
  if (!work.exclusive && !work.reads.has(row)) work.reads.set(row, row.version)
  return work.staged.has(row) ? work.staged.get(row) : row.value
}

// A key-only row never retains this reader or allocates a subscriber set.
export function reader<T>(slot: Slot<T>) {
  function read() {
    const snapshot = readSlot(slot)
    reading?.values?.set(read, snapshot)
    return snapshot
  }
  if (!rawBrowser && process.env.NODE_ENV !== "production") trace.link(read, slot)
  return read
}

// An unread item can still be revealed in the same transaction, or while
// this preparation is paused. Publish its value only with the rest of the list.
export function stage<T>(slot: Signal<T>, next: T) {
  if (Object.is(slot.value, next)) return
  const work = transaction()
  work.staged.set(slot, next)
  work.writes.push(() => {
    slot.value = next
    slot.version++
  })
  slot.forEach(work.add)
}

function cell<T>(value: T) {
  const slot = new Slot(value)
  return {
    read: reader(slot),
    stage(next: T) {
      stage(slot, next)
    },
    write(next: T) {
      if (Object.is(slot.value, next)) return
      slot.value = next
      slot.version++
      invalidate(slot)
    },
  }
}

/** Subscribe once per consumer, even when several bindings read its value. */
export function source<T>(input: Source<T>): () => T {
  const scope = owner()
  const value = cell(input.get())
  let leave: (() => void) | undefined
  onDispose(() => leave?.())
  transaction().effects.push(() => {
    if (scope.disposed) return
    leave = connect(input, value.write)
    if (scope.disposed) leave()
  })
  return value.read
}

export function sample<T>(source: Source<T>) {
  const snapshot = source.get()
  transaction().checks.push(() => Object.is(snapshot, source.get()))
  return { source, snapshot }
}

// The tentative snapshot feeds dependent bindings during preparation. The
// previous source stays subscribed until the replacement has committed.
export function follow<I, V>(
  read: () => I,
  select: (input: I) => { source: Source<V>; snapshot: V },
) {
  const scope = owner()
  let current: Source<V> | undefined
  let leave: (() => void) | undefined
  let output: ReturnType<typeof cell<V>>
  function disconnect() {
    const stop = leave
    leave = current = undefined
    stop?.()
  }
  onDispose(disconnect)
  bind(read, (input) => {
    const { source: next, snapshot } = select(input)
    if (output) output.stage(snapshot)
    else output = cell(snapshot)
    const work = transaction()
    // Releasing an old source can throw. The replacement still connects in
    // the activation phase, and teardown must never repeat the failed release.
    if (current && next !== current) work.writes.push(disconnect)
    work.effects.push(() => {
      if (scope.disposed) return
      if (next === current) {
        output.write(next.get())
        return
      }
      // An old subscription can still have a queued notification, even
      // after switching away and back to the same store.
      let active = true
      function update() {
        if (active) output.write(next.get())
      }
      const stop = next.subscribe(update)
      current = next
      leave = () => {
        active = false
        stop()
      }
      if (scope.disposed) leave()
      else update()
    })
  })
  return output!.read
}

// A send can reach a native listener through any number of ordinary props
// and calculations. Identify it at the actor boundary, before aliases exist.
export const actions = new WeakSet<object>()
const snapshots = new WeakSet<object>()

function remember(current: unknown) {
  if (!current || typeof current !== "object" || snapshots.has(current)) return
  snapshots.add(current)
  if (current instanceof Map) {
    for (const row of current.values()) remember(row)
    return
  }
  if ("send" in current && current.send && typeof current.send === "object") {
    for (const fn of Object.values(current.send)) if (typeof fn === "function") actions.add(fn)
  }
  if ("children" in current && current.children && typeof current.children === "object") {
    for (const child of Object.values(current.children)) remember(child)
  }
}

export function view<T>(input: Source<T>): Source<T> {
  return {
    subscribe: input.subscribe,
    get() {
      const current = input.get()
      remember(current)
      return current
    },
  }
}

function live(scope: Owner) {
  const work = transaction()
  for (let parent: Owner | undefined = scope; parent; parent = parent.parent) {
    if (parent.disposed || work.leaving.has(parent)) return false
    if (work.parts) work.owners.add(parent)
  }
  return true
}

// A calculation listens only while a committed consumer needs it. Chained
// calculations attach from the outside in and detach with the last reader.
class Calculation extends Slot<unknown> {
  readonly binding: Binding
  inputs: Cells

  constructor(prepare: () => void) {
    super(undefined)
    this.binding = { order: ++order, root: this.root, prepare }
  }

  // Readers created alongside this calculation can join before connect()
  // publishes its dependencies. The calculation itself is still private.
  reserve(reader: Binding) {
    super.subscribe(reader)
  }

  subscribe(binding: Binding) {
    if (!this.observed) {
      for (const input of members(this.inputs)) input.subscribe(this.binding)
    }
    super.subscribe(binding)
  }

  unsubscribe(binding: Binding) {
    super.unsubscribe(binding)
    if (this.observed) return
    for (const input of members(this.inputs)) input.unsubscribe(this.binding)
    this.root.pending.delete(this.binding)
    this.binding.retry?.delete(this.binding)
  }

  connect(next: Cells) {
    if (this.observed && !sameInputs(this.inputs, next)) {
      reconnect(this.binding, { previous: this.inputs, next })
    }
    this.inputs = next
    if (!rawBrowser && process.env.NODE_ENV !== "production") trace.depends(this, members(next))
  }
}

export function derive<T>(compute: () => T) {
  type Memo = { value: T; inputs: Inputs & { values: Values } }
  let committed: Memo | undefined
  const output = new Calculation(prepare)
  // Only this transaction can prepare readers on the output itself.
  transaction().memo.set(output, true)
  const scope = owner()

  function evaluate(inputs: Memo["inputs"], cache: Memo | undefined) {
    if (!cache) return compute()
    for (const [read, previous] of cache.inputs.values) {
      if (!Object.is(read(), previous)) {
        inputs.cells = undefined
        inputs.values.clear()
        return compute()
      }
    }
    return cache.value
  }

  function refresh() {
    const work = transaction()
    const inputs: Memo["inputs"] = { cells: undefined, values: new Map() }
    const { value } = track(() => evaluate(inputs, committed), inputs)
    const next = { value, inputs }
    work.memo.set(read, next)
    if (!rawBrowser && process.env.NODE_ENV !== "production")
      trace.prepared(output, members(inputs.cells))
    work.writes.push(() => {
      committed = next
      output.connect(inputs.cells)
    })
    stage(output, value)
    return next
  }

  function prepare() {
    const work = transaction()
    if (!live(scope)) return
    try {
      refresh()
    } catch (error) {
      // A branch may stop reading the value in this same update. Only a
      // consumer that still needs it should surface the failed calculation.
      work.memo.set(read, { error })
      output.forEach(work.add)
    }
  }

  function read(): T {
    const work = transaction()
    const pending = work.memo.get(read) as Memo | { error: unknown } | undefined
    if (pending && "error" in pending) throw pending.error
    // Live producers prepare before their consumers. A dormant calculation
    // must recheck the inputs it missed before anyone can use its cache.
    const cache = pending ?? (output.observed && committed ? committed : refresh())
    if (reading && cache.inputs.cells) {
      record(reading, output)
      if (!committed && work.memo.has(output)) reading.fresh = output
      reading.values?.set(read, cache.value)
    }
    return cache.value
  }
  return read
}

function members(cells: Cells) {
  return !cells ? [] : cells instanceof Slot ? [cells] : cells
}

function contains(cells: Cells, input: Cell) {
  if (Array.isArray(cells)) return cells.includes(input)
  return cells instanceof Set ? cells.has(input) : cells === input
}

function reconnect(binding: Binding, { previous, next }: { previous: Cells; next: Cells }) {
  for (const input of members(previous)) if (!contains(next, input)) input.unsubscribe(binding)
  for (const input of members(next)) input.subscribe(binding)
}

function sameInputs(current: Cells, next: Cells) {
  if (current === next) return true
  if (Array.isArray(current) && Array.isArray(next))
    return next.includes(current[0]) && next.includes(current[1])
  if (!(current instanceof Set && next instanceof Set) || current.size !== next.size) return false
  for (const cell of current) if (!next.has(cell)) return false
  return true
}

let order = 0

type Method = "get" | "has" | "index"
export type Access<T, K, V> = {
  method: Method
  select: (table: T, key: K) => V
}

// A method named get or has may perform arbitrary work. Only native
// collections let a producer read ahead of a row's conditional guards.
export function indexable(table: unknown, method: Method) {
  if (method === "index") return true
  if (!table || typeof table !== "object" || Object.hasOwn(table, method)) return false
  const proto = Object.getPrototypeOf(table)
  return proto === Map.prototype || (method === "has" && proto === Set.prototype)
}

// One producer per list checks the keys its rows actually read. New
// entries stay private until commit so failed renders cannot retain keys.
export function lookup<T, K, V>(
  read: () => T,
  {
    method,
    select,
    changes,
  }: Access<T, K, V> & {
    changes?: (before: T | undefined, next: T) => readonly K[] | undefined
  },
) {
  const scope = owner()
  const binding: Binding = { order: ++order, root: scope.root, prepare }
  let entries = new Map<K, Entry>()
  let committed: T | undefined
  let cells: Cells
  let revision = 0
  const empty = Symbol()

  class Entry extends Slot<V> {
    pending: V | typeof empty = empty

    get current() {
      return this.pending === empty ? this.value : this.pending
    }

    constructor(
      readonly key: K,
      value: V,
    ) {
      super(value)
    }

    reserve(reader: Binding) {
      if (!this.observed) snapshot().reserved++
      super.subscribe(reader)
    }

    subscribe(reader: Binding) {
      if (!this.observed) {
        if (!entries.size) for (const cell of members(cells)) cell.subscribe(binding)
        entries.set(this.key, this)
        revision++
      }
      super.subscribe(reader)
    }

    unsubscribe(reader: Binding) {
      super.unsubscribe(reader)
      // A discarded draft can share a key with a newer live entry.
      if (this.observed || entries.get(this.key) !== this) return
      entries.delete(this.key)
      revision++
      if (entries.size) return
      for (const cell of members(cells)) cell.unsubscribe(binding)
      scope.root.pending.delete(binding)
      binding.retry?.delete(binding)
    }
  }

  type Snapshot = { table: T; opaque: boolean; fresh: Map<K, Entry>; reserved: number }
  function snapshot() {
    const work = transaction()
    const pending = work.memo.get(snapshot) as Snapshot | undefined
    if (pending) return pending
    const { value: table, inputs } = track(read)
    const next: Snapshot = {
      table,
      opaque: !indexable(table, method),
      fresh: new Map(),
      reserved: 0,
    }
    work.memo.set(snapshot, next)
    work.writes.push(() => {
      committed = table
      const reconnecting = entries.size && !sameInputs(cells, inputs.cells)
      if (reconnecting) reconnect(binding, { previous: cells, next: inputs.cells })
      cells = inputs.cells
      if (!rawBrowser && process.env.NODE_ENV !== "production") {
        const parents = members(cells)
        if (reconnecting) for (const entry of entries.values()) trace.depends(entry, parents)
        for (const entry of next.fresh.values()) trace.depends(entry, parents)
      }
      if (!next.reserved) return
      // Publish the prepared index in one step. A calculation may have
      // read a key without mounting a reader, so omit any dormant keys.
      if (next.reserved === next.fresh.size) entries = next.fresh
      else
        for (const [key, entry] of next.fresh) {
          if (entry.observed) entries.set(key, entry)
        }
      revision++
      for (const cell of members(cells)) cell.subscribe(binding)
    })
    return next
  }

  // A concurrent mount or removal can change the set of keys while a
  // deferred scan is paused. Retry with the new set before committing.
  function check() {
    const work = transaction()
    if (!work.parts || work.memo.has(binding)) return
    const version = revision
    work.memo.set(binding, version)
    work.checks.push(() => revision === version)
  }

  function* scan() {
    const work = transaction()
    let table: T
    try {
      const next = snapshot()
      if (next.opaque) {
        for (const entry of entries.values()) {
          entry.forEach(work.add)
          if (work.parts) yield
        }
        return
      }
      table = next.table
    } catch (error) {
      // The entire path may be absent on the way out of a branch.
      for (const entry of entries.values()) {
        work.memo.set(entry, { error })
        entry.forEach(work.add)
        if (work.parts) yield
      }
      return
    }
    const keys = changes?.(committed, table)
    if (keys) {
      const changed: Entry[] = []
      for (const key of keys) {
        const entry = entries.get(key)
        if (entry) changed.push(entry)
      }
      if (work.exclusive) stageEntries(table, changed)
      else for (const entry of changed) stage(entry, select(table, entry.key))
      return
    }
    const hint = method !== "index" && change(committed, table)
    if (hint) {
      const entry = entries.get(hint.key as K)
      if (!entry) return
      if (work.exclusive) stageEntries(table, [entry])
      else stage(entry, select(table, entry.key))
      return
    }
    if (work.exclusive) {
      stageEntries(table)
      return
    }
    for (const entry of entries.values()) {
      try {
        stage(entry, select(table, entry.key))
      } catch (error) {
        // A row can switch keys or disappear in this same transaction.
        work.memo.set(entry, { error })
        entry.forEach(work.add)
      }
      if (work.parts) yield
    }
  }

  // An exclusive scan owns these entries until commit or rollback. Share
  // one pair of callbacks across all the keys that actually change.
  function stageEntries(table: T, candidates: Iterable<Entry> = entries.values()) {
    const work = transaction()
    const changed: Entry[] = []
    work.discard.push(() => {
      for (const entry of changed) entry.pending = empty
    })
    for (const entry of candidates) {
      try {
        const next = select(table, entry.key)
        if (Object.is(entry.value, next)) continue
        changed.push(entry)
        entry.pending = next
      } catch (error) {
        work.memo.set(entry, { error })
      }
      entry.forEach(work.add)
    }
    if (changed.length)
      work.writes.push(() => {
        for (const entry of changed) {
          entry.value = entry.current
          entry.pending = empty
          entry.version++
        }
      })
  }

  function prepare() {
    if (!live(scope)) return
    check()
    const steps = scan()
    const { parts } = transaction()
    if (parts) parts.push(steps)
    else steps.next()
  }

  return function get(key: K): V {
    check()
    const work = transaction()
    let entry = entries.get(key)
    const pending = entry ? (work.memo.get(snapshot) as Snapshot | undefined) : snapshot()
    // Let each live row read and subscribe to an opaque receiver directly.
    if (pending?.opaque) return select(read(), key)
    if (!entry) {
      const { fresh, table } = pending!
      entry = fresh.get(key)
      if (!entry) {
        entry = new Entry(key, select(table, key))
        fresh.set(key, entry)
      }
      if (!entries.size && reading) reading.fresh = entry
    }
    const failure = work.memo.get(entry) as { error: unknown } | undefined
    if (failure) throw failure.error
    const result = work.exclusive
      ? entry.current
      : work.staged.has(entry)
        ? work.staged.get(entry)
        : entry.value
    if (reading) {
      if (work.exclusive) collect(reading, entry)
      else record(reading, entry)
      // A prop may outlive its last reader. Rejoin by key after dormancy.
      reading.values?.set(() => get(key), result)
    }
    return result as V
  }
}

// The urgent binding captures only the next input. Its consumers remain
// subscribed to the committed value until background preparation succeeds.
export function deferred<T>(read: () => T) {
  const scope = owner()
  let output: ReturnType<typeof cell<T>>
  let latest: T
  const binding: Binding = {
    order: ++order,
    root: scope.root,
    prepare: () => output.stage(latest),
  }
  bind(read, (value) => {
    if (!output) output = cell(value)
    else
      transaction().effects.push(() => {
        if (scope.disposed) return
        latest = value
        enqueue(binding)
      })
  })
  onDispose(() => cancel(binding))
  return output!.read
}

function writeText(target: TextBinding, value: unknown) {
  const label = content(value)
  if (label !== target.value) transaction().writes.push({ target, value: label })
}

// A compiled text row has exactly one possible reader of its item.
// The row itself owns the item, its lifetime and its external subscriptions.
type Label = {
  tag: string
  read: () => unknown
  display: (parent: Element, input: { value: unknown; reactive: boolean }) => TextBinding | void
}
export type RowContext = { parent: Owner; source?: trace.RowSource }

export class TextRow<T> extends Owner implements Binding, Signal<T> {
  readonly order = ++order
  readonly range: HTMLElement
  private readonly read: () => unknown
  value: T
  version = 0
  retry?: Set<Binding>
  private used = false
  private cells: Cells
  private readonly target: TextBinding | void

  constructor(value: T, { context, label }: { context: RowContext; label: Label }) {
    super(context.parent)
    this.value = value
    this.read = label.read
    this.range = document.createElement(label.tag)
    this.target = this.run(() => {
      const { value, inputs } = this.evaluate()
      this.used = !!inputs.used
      const cells = inputs.cells
      if (cells) {
        if (cells === inputs.fresh) {
          this.cells = cells
          inputs.fresh.reserve(this)
        } else
          transaction().writes.push(() => {
            if (this.disposed) return
            this.cells = cells
            for (const cell of members(cells)) cell.subscribe(this)
          })
      }
      const target = label.display(this.range, { value, reactive: this.used || !!cells })
      if (!rawBrowser && process.env.NODE_ENV !== "production" && target)
        trace.row(target.node, {
          source: context.source,
          value,
          inputs: members(cells),
          used: this.used,
        })
      return target
    })
  }

  get scope() {
    return this
  }

  forEach(visit: (binding: Binding) => void) {
    if (this.used) visit(this)
  }

  private evaluate() {
    return track(this.read, { cells: undefined, row: this })
  }

  prepare() {
    if (!this.target || !live(this)) return
    const { value, inputs } = this.evaluate()
    const next = inputs.cells
    const used = !!inputs.used
    if (used !== this.used || !sameInputs(this.cells, next))
      transaction().writes.push(() => {
        if (this.disposed) return
        reconnect(this, { previous: this.cells, next })
        this.cells = next
        this.used = used
      })
    writeText(this.target, value)
    if (!rawBrowser && process.env.NODE_ENV !== "production")
      trace.row(this.target.node, { value, inputs: members(next), used })
  }

  override dispose() {
    if (this.disposed) return
    for (const cell of members(this.cells)) cell.unsubscribe(this)
    this.root.pending.delete(this)
    this.retry?.delete(this)
    super.dispose()
  }
}

// The first read mounts the target. Subsequent reads can change subscriptions
// even when the target displays the same value.
type Target<T> = TextBinding | ((value: T) => void)

// A binding is itself its queue entry and cleanup. Methods are shared
// by every mounted binding, even in a list with many thousands of rows.
class Observer<T> implements Binding {
  readonly order = ++order
  readonly scope = owner()
  readonly root = this.scope.root
  retry?: Set<Binding>
  private cells: Cells
  private subscribed = false
  private readonly target: Target<T> | void

  constructor(
    private readonly read: () => T,
    start: (value: T, reactive: boolean) => Target<T> | void,
  ) {
    const { value, inputs } = this.evaluate()
    const cells = inputs.cells
    this.cells = cells
    // Readers can join private inputs immediately. Attach to live inputs
    // only at commit so they never notify a discarded candidate.
    const { item } = this.scope
    if (item && contains(cells, item)) item.subscribe(this)
    if (cells && cells !== item) {
      register(this.scope, this)
      // Join one private input, optionally alongside the row item.
      const fresh = inputs.fresh
      if (fresh && (cells === fresh || (item && Array.isArray(cells) && cells.includes(item)))) {
        fresh.reserve(this)
        this.subscribed = true
      } else transaction().writes.push(this)
    }
    this.target = start(value, !!cells)
    if (!rawBrowser && process.env.NODE_ENV !== "production")
      trace.evaluated(read, {
        value,
        inputs: members(cells),
        text: this.target && typeof this.target !== "function" ? this.target : undefined,
      })
  }

  subscribe() {
    if (this.scope.disposed) return
    this.subscribed = true
    for (const cell of members(this.cells)) {
      if (cell !== this.scope.item) cell.subscribe(this)
    }
  }

  dispose() {
    // Pending subscriptions have nothing to release.
    if (!this.subscribed) return
    for (const cell of members(this.cells)) cell.unsubscribe(this)
    this.root.pending.delete(this)
    this.retry?.delete(this)
  }

  private evaluate() {
    const result = track(this.read, {
      cells: undefined,
      item: this.scope.item,
    })
    if (!rawBrowser && process.env.NODE_ENV !== "production")
      trace.collection(this.read, members(result.inputs.cells))
    return result
  }

  prepare() {
    const target = this.target
    if (!target || !live(this.scope)) return
    const { value, inputs } = this.evaluate()
    const next = inputs.cells
    if (!sameInputs(this.cells, next))
      transaction().writes.push(() => {
        if (this.scope.disposed) return
        if (!this.subscribed && next && next !== this.scope.item) {
          register(this.scope, this)
          this.subscribed = true
        }
        reconnect(this, { previous: this.cells, next })
        this.cells = next
      })
    if (typeof target === "function") target(value)
    else writeText(target, value)
    if (!rawBrowser && process.env.NODE_ENV !== "production")
      trace.evaluated(this.read, {
        value,
        inputs: members(next),
        text: typeof target === "function" ? undefined : target,
      })
  }
}

export function observe<T>(
  read: () => T,
  start: (value: T, reactive: boolean) => Target<T> | void,
) {
  return new Observer(read, start)
}

export function bind<T>(read: () => T, apply: (value: T) => void) {
  observe(read, (previous) => {
    apply(previous)
    return (value) => {
      if (Object.is(value, previous)) return
      transaction().writes.push(() => {
        previous = value
      })
      apply(value)
    }
  })
}

/** Owned work and lifecycle callbacks require stable inputs. */
export function fixed<T>(read: () => T) {
  const { value, inputs } = track(read)
  if (inputs.cells) {
    let message = "Use stable inputs for machine, ref and cleanup setup or key the component"
    if (!rawBrowser && process.env.NODE_ENV !== "production")
      message += trace.unstable(members(inputs.cells))
    throw new Error(message)
  }
  return value
}

// TS checks the source-level signature. The compiler calls .live and supplies
// readers to generated bindings. Never silently render a frozen snapshot.
export function intrinsic(live: (...args: never[]) => unknown) {
  return Object.assign(
    (): never => {
      throw new Error("Compile this TSX module with fsm() from @understudy-build/fsm/vite")
    },
    { live },
  )
}
