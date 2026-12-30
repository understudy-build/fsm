/**
 * `SHARD=2/16 pnpm test:mutate` checks every sixteenth change, from the second on. Each shard numbers
 * the changes alike, so together they check all of them. A shard reports the rest as `errors`, which
 * the score leaves out.
 */
const [index, count] = (process.env.SHARD ?? "1/1").split("/").map(Number)

export const strykerPlugins = [
  {
    kind: "Checker",
    name: "shard",
    factory: () => ({
      async init() {},
      async check(mutants) {
        return Object.fromEntries(
          mutants.map(({ id }) => [
            id,
            Number(id) % count === index - 1
              ? { status: "passed" }
              : { status: "compileError", reason: "Another shard checks it" },
          ]),
        )
      },
    }),
  },
]
