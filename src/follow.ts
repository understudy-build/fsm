import { configure } from "./work.js"

type Callback = (...args: never[]) => unknown
type Run = Callback & {
  readonly [configure]?: { settings?: Settings; bind: (settings: Settings) => Callback }
}
type Job = Run | { readonly run: Run; readonly key?: Callback | undefined }
export type Settings = {
  readonly children?: Record<string, Settings> | undefined
  readonly initial?: unknown
  readonly tasks?: Record<string, Callback>
  readonly work?: { readonly spec: Partial<Record<string, Job>> } | undefined
  readonly watch?: { readonly spec: readonly Job[] } | undefined
  readonly each?: { readonly spec: { readonly keys: Callback; readonly run: Run } } | undefined
  readonly onStep?: unknown
  readonly onOutput?: unknown
  readonly onError?: unknown
  readonly done?: unknown
}

function runner(job?: Job) {
  if (!job) throw new TypeError("Changing work requires a new machine key")
  return typeof job === "function" ? job : job.run
}

/** Capture the worker layout once and read callbacks only from committed renders. */
export function callbacks(read: () => Settings | undefined): Settings {
  // Install each job once per key. A child has its own jobs, which follow the same rule.
  function forward(job: Job, read: () => Job | undefined): Job {
    const first = runner(job)
    const slot = first[configure]
    const run = slot
      ? slot.bind(callbacks(() => runner(read())[configure]?.settings))
      : (...args: never[]) => runner(read())(...args)
    if (typeof job === "function") return run
    return {
      ...job,
      run,
      key:
        job.key &&
        ((...args: never[]) => {
          const next = read()
          return typeof next === "object" ? next.key?.(...args) : undefined
        }),
    }
  }

  // Named workers, services and keyed families all hold a table of functions.
  // Read a watch by position since its membership is fixed for this machine key.
  function table<T extends Partial<Record<string, Job>>>(jobs: T, current: () => T | undefined): T {
    return Object.fromEntries(
      Object.entries(jobs).map(([name, job]) => [name, job && forward(job, () => current()?.[name])]),
    ) as T
  }
  const options = read()
  function setup<K extends "work" | "each">(name: K) {
    const group = options?.[name]
    return group && { ...group, spec: table(group.spec, () => read()?.[name]?.spec) }
  }
  const watch = options?.watch
  return {
    ...options,
    work: setup("work"),
    each: setup("each"),
    watch: watch && {
      ...watch,
      spec: watch.spec.map((job, i) => forward(job, () => read()?.watch?.spec[i])),
    },
    children:
      options?.children &&
      Object.fromEntries(
        Object.keys(options.children).map((name) => [name, callbacks(() => read()?.children?.[name])]),
      ),
    tasks: table(options?.tasks ?? {}, () => read()?.tasks),
    get initial() {
      return read()?.initial
    },
    get onStep() {
      return read()?.onStep
    },
    get onOutput() {
      return read()?.onOutput
    },
    get onError() {
      return read()?.onError
    },
    get done() {
      return read()?.done
    },
  }
}
