import { configure } from "./work.js"

type Callback = (...args: never[]) => unknown
type Run = Callback & {
  readonly [configure]?: { settings?: Settings; bind: (settings: Settings) => Callback }
}
type Job = Run | { readonly run: Run; readonly key?: Callback }
export type Settings = {
  readonly children?: Record<string, Settings> | undefined
  readonly initial?: unknown
  readonly tasks?: Record<string, Callback>
  readonly work?: { readonly spec: Partial<Record<string, Job>> }
  readonly watch?: { readonly spec: readonly Job[] }
  readonly each?: { readonly spec: { readonly keys: Callback; readonly run: Run } }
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
      key: (...args: never[]) => {
        const next = read()
        return typeof next === "object" ? next.key?.(...args) : undefined
      },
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
  const { work, watch, each } = options ?? {}
  return {
    ...options,
    ...(work && { work: { ...work, spec: table(work.spec, () => read()?.work?.spec) } }),
    ...(watch && {
      watch: { ...watch, spec: watch.spec.map((job, i) => forward(job, () => read()?.watch?.spec[i])) },
    }),
    ...(each && { each: { ...each, spec: table(each.spec, () => read()?.each?.spec) } }),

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
