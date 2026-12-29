/** How many times more cases to generate than on a pull request. The nightly run sets it. */
const scale = Number(process.env.FSM_SCALE ?? 1)

export const runs = (count: number) => ({ numRuns: Math.ceil(count * scale) })
/** The longest that a property may take, in milliseconds. */
export const limit = 60_000 * Math.max(1, scale)
