import { emit, machine, stay, type Cases } from "../src/index.js"

type Build = {
  compiled: boolean
  discovered: boolean
  tests: readonly string[]
  exclude: readonly string[]
  started: readonly string[]
  passed: readonly string[]
  failed: readonly string[]
}
type Event = Cases<{
  compile: void
  discover: { tests: string[]; expandFirst?: boolean }
  exclude: { test: string }
  pass: { test: string }
  fail: { test: string }
}>

function scan(build: Build): Build {
  if (!build.compiled || !build.discovered) return build
  const needed = build.tests.filter((test) => !build.exclude.includes(test))
  const started = new Set([...build.started, ...needed])
  if (needed.every((test) => build.passed.includes(test))) started.add("package")
  return { ...build, started: [...started] }
}

// Reproduce the original race and check the fix against the same schedules.
export const pipeline = machine<{ state: Cases<{ building: Build }>; event: Event }>()({
  initial: {
    _tag: "building",
    compiled: false,
    discovered: false,
    tests: [],
    exclude: [],
    started: [],
    passed: [],
    failed: [],
  },
  states: {
    building: {
      compile: stay(({ _tag, ...build }) => scan({ ...build, compiled: true })),
      discover: stay(({ _tag, ...build }, { tests, expandFirst }) => {
        const discovered = { ...build, discovered: true }
        const current = expandFirst ? discovered : scan(discovered)
        return scan({ ...current, tests: [...tests] })
      }),
      exclude: stay(({ _tag, ...build }, { test }) => ({
        ...build,
        exclude: [...build.exclude, test],
      })),
      pass: stay(({ _tag, ...build }, { test }) => scan({ ...build, passed: [...build.passed, test] })),
      fail: stay(({ _tag, ...build }, { test }) =>
        emit({ ...build, failed: [...build.failed, test] }, { _tag: "failure", test }),
      ),
    },
  },
})
