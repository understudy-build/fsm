import * as f from "../src/index.js"
import { emit } from "../src/workflow.js"

type Build = {
  compiled: boolean
  discovered: boolean
  tests: readonly string[]
  exclude: readonly string[]
  started: readonly string[]
  passed: readonly string[]
  failed: readonly string[]
}
type Event = {
  compile: void
  discover: { tests: string[]; expandFirst?: boolean }
  exclude: { test: string }
  pass: { test: string }
  fail: { test: string }
}

function scan(build: Build): Build {
  if (!build.compiled || !build.discovered) return build
  const needed = build.tests.filter((test) => !build.exclude.includes(test))
  const started = new Set([...build.started, ...needed])
  if (needed.every((test) => build.passed.includes(test))) started.add("package")
  return { ...build, started: [...started] }
}

// Reproduce the original race and check the fix against the same schedules.
export const pipeline = f.machine<{ state: { building: Build }; event: Event }>()({
  initial: {
    state: "building",
    data: {
      compiled: false,
      discovered: false,
      tests: [],
      exclude: [],
      started: [],
      passed: [],
      failed: [],
    },
  },
  states: {
    building: {
      compile: f.stay((build) => scan({ ...build, compiled: true })),
      discover: f.stay((build, { tests, expandFirst }) => {
        const discovered = { ...build, discovered: true }
        const current = expandFirst ? discovered : scan(discovered)
        return scan({ ...current, tests: [...tests] })
      }),
      exclude: f.stay((build, { test }) => ({
        ...build,
        exclude: [...build.exclude, test],
      })),
      pass: f.stay((build, { test }) => scan({ ...build, passed: [...build.passed, test] })),
      // The corpus reads this output under the tag that its source document gives it.
      fail: f.stay((build, { test }) =>
        emit({ ...build, failed: [...build.failed, test] }, { _tag: "failure", test }),
      ),
    },
  },
})
