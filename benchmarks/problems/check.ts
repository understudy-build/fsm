import { judge } from "./judge.js"

/** Runs one solution against the rules on many random schedules. */
export async function check(
  solution: { create: (services: never) => never },
  { rules, services }: { rules: () => never; services: (world: never) => never },
  { from = 0, count = 500 } = {},
) {
  for (let seed = from; seed < from + count; seed++) {
    const broken = await judge((world) => solution.create(services(world as never)), {
      rules,
      seed,
    })
    if (broken) return `seed ${seed}: ${broken}`
  }
  return undefined
}
