import type { TaskPlan } from "./activity.js"
import { invalid } from "./model.js"
import type { Host } from "./work.js"

export const implementation = Symbol()

export async function invoke(
  call: () => unknown,
  resolve: (value: unknown) => void,
  reject: (error: unknown) => void,
) {
  let value: unknown
  try {
    value = await call()
  } catch (error) {
    return reject(error)
  }
  resolve(value)
}
/** Read a task from the options, or the one that its declaration carries. */
export function takeTask(
  { opts }: Pick<Host, "opts">,
  plan: Pick<TaskPlan, "name" | typeof implementation>,
) {
  const { name } = plan
  const tasks = opts?.tasks as Record<string, unknown> | undefined
  const override = tasks && Object.hasOwn(tasks, name) ? tasks[name] : undefined
  const service = override === undefined ? plan[implementation] : override
  if (typeof service !== "function") invalid(`Missing task for "${name}"`)
  return service
}

export function takeWatch({ opts }: Pick<Host, "opts">, name: string) {
  const watches = opts?.watch as Record<string, unknown> | undefined
  const fn = watches && Object.hasOwn(watches, name) ? watches[name] : undefined
  if (typeof fn !== "function") invalid(`Missing watch for "${name}"`)
  return fn as (input: unknown, channel: object) => unknown
}
