import { invalid } from "./model.js"
import type { Host } from "./work.js"

/** Find what the owner of the actor lends under this name. */
export function takeSupply({ opts, control }: Pick<Host, "opts" | "control">, name: string) {
  const supplies = opts?.resources
  const supply = supplies && Object.hasOwn(supplies, name) ? supplies[name] : undefined
  return supply ?? control?.supply(name) ?? invalid(`Missing resource "${name}"`)
}
