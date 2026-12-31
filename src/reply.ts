import type { Plan } from "./activity.js"
import type { Event } from "./model.js"

export type Operation = {
  readonly name: string
  readonly item?: unknown
  readonly resolve: (value: unknown) => boolean
  readonly reject: (error: unknown) => boolean
  readonly push?: (value: unknown) => boolean
  readonly fail?: (error: unknown) => boolean
}
export type Branch = {
  readonly children: Record<string, Branch | ReadonlyMap<unknown, Branch> | undefined>
  readonly pending: readonly Operation[]
  readonly streams: readonly Operation[]
  readonly send: (event: Event) => void
}
export type Site = {
  readonly plan: Exclude<Plan, { members: unknown }>
  readonly type: string
  readonly data: unknown
}

export function reply(node: Branch, { plan, type, data }: Site): string | undefined {
  const { name } = plan
  const jobs = (plan.kind === "watch" ? node.streams : node.pending).filter(
    (job) => job.name === name,
  )
  const missing = `${name} is not running, so "${type}" cannot arrive`
  const keyed = jobs.some(({ item }) => item !== undefined)
  type Part = { readonly id: unknown; readonly value?: unknown; readonly cause?: unknown }
  const pick = (id: unknown) => jobs.find(({ item }) => item === id)
  if (type.endsWith(".fail")) {
    const job = keyed ? pick((data as Part).id) : jobs.at(-1)
    if (!job) return missing
    ;(plan.kind === "watch" ? job.fail! : job.reject)(keyed ? (data as Part).cause : data)
  } else if (type.endsWith(".each")) {
    const job = keyed ? pick((data as Part).id) : jobs.at(-1)
    if (!job) return missing
    job.push!(keyed ? (data as Part).value : data)
  } else if (keyed) {
    // A batch replies once, with the results of all its items.
    for (const { id, value } of data as readonly Part[]) {
      const job = pick(id)
      if (!job) return missing
      job.resolve(value)
    }
  } else {
    if (!jobs.length) return missing
    jobs.at(-1)!.resolve(data)
  }
  return undefined
}
