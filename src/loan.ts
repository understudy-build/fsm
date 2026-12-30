import type { Host, Run } from "./lifetime.js"
import { invalid, plain } from "./model.js"

// A missing field of a plain record selects undefined, never a property on Object.prototype.
// A class instance or a Map keeps its getters on its own prototype.
export function select(data: unknown, input: string): unknown {
  return plain(data) && !Object.hasOwn(data, input)
    ? undefined
    : (data as Record<string, unknown>)[input]
}

/** What a plan takes from the data of its state: the field that `input` names, or all of it. */
export const take = ({ input }: { readonly input?: string | undefined }, data: unknown) =>
  input === undefined ? data : select(data, input)

/** What a run works on. A step gives a call its input, and any other work reads the state. */
export const inputOf = ({ plan, input }: Pick<Run, "plan" | "input">, data: unknown) =>
  plan.asked ? input : take(plan as { input?: string }, data)

/** What the `fail` route of borrowed work or a call receives. Several calls can be open, so each says which one it was. */
export const blame = (
  { plan: { asked }, input }: Run,
  fault: { kind: "unavailable" | "lost" } | { kind: "failed"; cause: unknown },
) => (asked ? { ...fault, input } : fault)

export function takeSupply({ opts, control }: Pick<Host, "opts" | "control">, name: string) {
  const supplies = opts?.resources
  const supply = supplies && Object.hasOwn(supplies, name) ? supplies[name] : undefined
  return supply ?? control?.supply(name) ?? invalid(`Missing resource "${name}"`)
}
