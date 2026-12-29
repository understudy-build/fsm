// Usage: node speed.mjs <problem> [reference]
// Prints the median time of one operation in microseconds, for each style. With a reference
// checkout, it times the fsm solution on the library built there and on the one built here.
import { bundle, checkout, load, styles } from "./build.mjs"

const [problem, reference] = process.argv.slice(2)
const { loads, growing } = await load(await bundle(`export * from "./load.js"`))
const grows = growing.includes(problem)

/** Bundle a solution. Each call of the result imports it afresh, so the engine optimizes it anew. */
async function solution(style, library = checkout) {
  const code = await bundle(`export { create } from "./${problem}/${style}.js"`, {
    library,
    minify: true,
  })
  let imports = 0
  return async () => (await load(code, `${library} ${imports++}`)).create
}
async function time(create, size) {
  const work = loads[problem](create, size)
  const start = performance.now()
  await work.run()
  const elapsed = ((performance.now() - start) * 1000) / work.ops
  if (!work.check()) throw new Error(`${problem} did not finish its workload`)
  work.stop()
  return elapsed
}
const middle = (values, at = 0.5) =>
  values.toSorted((a, b) => a - b)[Math.round(at * (values.length - 1))]

async function compareStyles() {
  const solutions = {}
  for (const style of styles) solutions[style] = await (await solution(style))()
  const speed = Object.fromEntries(styles.map((style) => [style, {}]))
  for (const size of grows ? [10, 100, 1000] : [1]) {
    const times = Object.fromEntries(styles.map((style) => [style, []]))
    const rounds = size === 1000 ? 7 : 25
    for (let round = -5; round < rounds; round++)
      for (const style of styles) {
        const elapsed = await time(solutions[style], size)
        if (round >= 0) times[style].push(elapsed)
      }
    for (const style of styles) speed[style][size] = middle(times[style])
  }
  return speed
}
async function compareLibraries() {
  const size = grows ? 100 : 1
  const sides = [await solution("fsm", reference), await solution("fsm")]
  const times = [[], []]
  const ratios = []
  for (let round = 0; round < 15; round++) {
    const creates = [await sides[0](), await sides[1]()]
    const fastest = [Infinity, Infinity]
    for (let sample = -2; sample < 7; sample++)
      for (const side of (sample + round) % 2 ? [1, 0] : [0, 1]) {
        const elapsed = await time(creates[side], size)
        // The fastest sample has the least interference from the rest of the host.
        if (sample >= 0) fastest[side] = Math.min(fastest[side], elapsed)
      }
    for (const side of [0, 1]) times[side].push(fastest[side])
    ratios.push(fastest[1] / fastest[0] - 1)
  }
  return {
    size,
    before: middle(times[0]),
    after: middle(times[1]),
    change: middle(ratios),
    low: middle(ratios, 0.1),
    high: middle(ratios, 0.9),
  }
}
console.log(JSON.stringify(await (reference ? compareLibraries() : compareStyles())))
