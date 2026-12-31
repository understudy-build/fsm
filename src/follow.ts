import type { Plan } from "./activity.js"
import { implementation } from "./service.js"
import type { RuntimeModel } from "./transition.js"

type Callback = (...args: never[]) => unknown
type Table = Readonly<Partial<Record<string, Callback>>>
export type Settings = {
  readonly children?: Readonly<Record<string, Settings | undefined>> | undefined
  readonly initial?: unknown
  readonly tasks?: Table | undefined
  readonly watch?: Table | undefined
  readonly onOutput?: unknown
  readonly onError?: unknown
}

type Model = Pick<RuntimeModel, "plans">
const members = (plans: readonly Plan[]): (readonly [name: string, model: Model])[] =>
  plans.flatMap((plan) =>
    "members" in plan ? plan.members.map(({ name, model }) => [name, model] as const) : [],
  )
/** A job can share its name with a method of every object. */
const at = <A>(table: Readonly<Record<string, A>> | undefined, name: string) =>
  table && Object.hasOwn(table, name) ? table[name] : undefined

/** Read callbacks only from committed renders. */
export function callbacks({ plans }: Model, read: () => Settings | undefined): Settings {
  const children = new Map(members(plans))
  // A task with a service of its own can gain and lose its override between renders.
  // Calls and borrowed runs always bring theirs.
  const defaults = new Map(
    plans.flatMap((plan) =>
      plan.kind === "task" && !plan.asked && !plan.needs
        ? [[plan.name, plan[implementation] as Callback | undefined]]
        : [],
    ),
  )
  function table(kind: "tasks" | "watch", own?: typeof defaults) {
    function find(name: string) {
      const fn = at(read()?.[kind], name)
      return fn === undefined ? own?.get(name) : fn
    }
    const names = new Set([...(own?.keys() ?? []), ...Object.keys(read()?.[kind] ?? {})])
    return Object.fromEntries(
      Array.from(names, (name) => [
        name,
        find(name) &&
          ((...args: never[]) => {
            const fn = find(name)
            if (!fn) throw new TypeError("Changing work requires a new machine key")
            return fn(...args)
          }),
      ]),
    )
  }
  const names = new Set([...children.keys(), ...Object.keys(read()?.children ?? {})])
  return {
    ...read(),
    children: Object.fromEntries(
      Array.from(names, (name) => [
        name,
        callbacks(children.get(name) ?? { plans: [] }, () => at(read()?.children, name)),
      ]),
    ),
    tasks: table("tasks", defaults),
    watch: table("watch"),
    get initial() {
      return read()?.initial
    },
    get onOutput() {
      return read()?.onOutput
    },
    get onError() {
      return read()?.onError
    },
  }
}
