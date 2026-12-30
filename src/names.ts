import type { Plan, Services } from "./activity.js"
import { invalid } from "./model.js"

/** Types catch a misspelled name first. This is for callers without them. */
export function checkNames(services: Services | undefined, plans: readonly Plan[]) {
  const tasks = new Set<string | undefined>()
  const watches = new Set<string>()
  const resources = new Set<string>()
  for (const plan of plans) {
    if ("needs" in plan && plan.needs) resources.add(plan.needs.name)
    else if (plan.kind === "task" && !plan.asked) tasks.add(plan.name).add(plan.release)
    else if (plan.kind === "watch") watches.add(plan.name)
  }
  const unknown = (given: object = {}, names: ReadonlySet<string | undefined>) =>
    Object.keys(given).some((name) => !names.has(name))
  if (unknown(services?.tasks, tasks)) invalid("Unknown task binding")
  if (unknown(services?.watch, watches)) invalid("Unknown watch binding")
  if (unknown(services?.resources, resources)) invalid("Unknown resource")
}
