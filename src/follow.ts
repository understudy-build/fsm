type Callback = (...args: never[]) => unknown
export type Settings = {
  readonly children?: Readonly<Record<string, Settings | undefined>> | undefined
  readonly initial?: unknown
  readonly tasks?: Readonly<Record<string, Callback>> | undefined
  readonly watch?: Readonly<Record<string, Callback>> | undefined
  readonly onStep?: unknown
  readonly onOutput?: unknown
  readonly onError?: unknown
}

function invoke(fn?: Callback) {
  if (!fn) throw new TypeError("Changing work requires a new machine key")
  return fn
}

/** Capture the binding layout once and read callbacks only from committed renders. */
export function callbacks(read: () => Settings | undefined): Settings {
  function table<T extends Partial<Record<string, Callback>>>(
    jobs: T | undefined,
    current: () => T | undefined,
  ): T | undefined {
    if (!jobs) return undefined
    return Object.fromEntries(
      Object.entries(jobs).map(([name, fn]) => [
        name,
        fn && ((...args: never[]) => invoke(current()?.[name])(...args)),
      ]),
    ) as T
  }
  const options = read()
  return {
    ...options,
    children:
      options?.children &&
      Object.fromEntries(
        Object.keys(options.children).map((name) => [name, callbacks(() => read()?.children?.[name])]),
      ),
    tasks: table(options?.tasks, () => read()?.tasks),
    watch: table(options?.watch, () => read()?.watch),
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
  }
}
