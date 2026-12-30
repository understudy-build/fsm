import type { Root, Slot } from "./transaction.js"

type Dispose = () => void
type Cleanup = ((removing?: Element) => void) | { dispose: Dispose }

export class Owner {
  readonly root: Root
  readonly parent: Owner | undefined
  cleanup?: Cleanup | Set<Cleanup> | undefined
  disposed = false
  item?: Slot<unknown>

  constructor(parent: Owner | Root) {
    this.parent = "root" in parent ? parent : undefined
    this.root = "root" in parent ? parent.root : parent
  }

  run<T>(create: () => T) {
    return within({ parent: this, scope: this }, create)
  }

  // A row can leave early. Unlink it from the parent's cleanup stack.
  dispose(removing?: Element) {
    if (this.disposed) return
    this.disposed = true
    const parent = this.parent
    if (parent?.cleanup === this) parent.cleanup = undefined
    else if (parent?.cleanup instanceof Set) parent.cleanup.delete(this)
    const cleanup = this.cleanup
    if (!cleanup) return
    this.cleanup = undefined
    const errors: unknown[] = []
    for (const stop of cleanup instanceof Set ? [...cleanup].reverse() : [cleanup]) {
      try {
        // A sole list cleanup may rely on its row being removed. Other
        // callbacks can observe the children, so preserve normal teardown.
        if (typeof stop === "function") stop(stop === cleanup ? removing : undefined)
        else stop.dispose()
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length) throw new AggregateError(errors, "DOM cleanup failed")
  }
}

// A render that only creates detached DOM needs no lifetime of its own.
type Frame = { parent: Owner | Root; scope?: Owner }
let current: Frame | undefined

export function owner() {
  if (!current || current.scope?.disposed)
    throw new Error("Create DOM bindings inside a live mount")
  return (current.scope ??= new Owner(current.parent))
}

// An owner with no resources needs no entry in its parent's cleanup stack.
export function register(scope: Owner, dispose: Cleanup) {
  // A row with one binding only needs one cleanup slot.
  const current = scope.cleanup
  if (!current) {
    scope.cleanup = dispose
    // The list releases a row's lone binding. User cleanup, nested owners
    // and rows with several resources keep their place in the parent.
    if (scope.item && typeof dispose !== "function" && !(dispose instanceof Owner)) return
    if (scope.parent) register(scope.parent, scope)
  } else if (current instanceof Set) current.add(dispose)
  else if (current !== dispose) {
    scope.cleanup = new Set([current, dispose])
    if (scope.item && scope.parent) register(scope.parent, scope)
  }
}

export function onDispose(dispose: Dispose) {
  // Two resources may use the same callback.
  register(owner(), () => dispose())
}

export function setup<T>(create: () => T, parent: Owner | Root) {
  if ("root" in parent && parent.disposed)
    throw new Error("Cannot attach a child to a disposed owner")
  const frame: Frame = { parent }
  return { value: within(frame, create), scope: frame.scope }
}

function within<T>(frame: Frame, create: () => T) {
  const previous = current
  current = frame
  try {
    return create()
  } catch (error) {
    try {
      frame.scope?.dispose()
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "DOM setup and cleanup failed", { cause: cleanup })
    }
    throw error
  } finally {
    current = previous
  }
}
