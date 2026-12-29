// Reads a bundled solution and exits with 0 if it follows the rules. It runs in its own process,
// because a mistake can loop forever or exhaust the memory.
import { text } from "node:stream/consumers"

import { load } from "./build.mjs"

// Broken until the rules pass, even if loading throws. A mistake can also leave a rejection behind,
// which does not decide.
process.exitCode = 1
process.on("unhandledRejection", () => {})
process.on("uncaughtException", () => {})
const { run } = await load(await text(process.stdin))
process.exit((await run({ count: 400 })) === undefined ? 0 : 1)
