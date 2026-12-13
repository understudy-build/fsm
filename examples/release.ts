import * as p from "../src/index.js"

type Build = {
  compiled: boolean
  discovered: boolean
  tests: readonly string[]
  exclude: readonly string[]
  started: readonly string[]
  passed: readonly string[]
  failed: readonly string[]
}
type Event = p.Cases<{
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
export const pipeline = p.machine<{ state: p.Cases<{ building: Build }>; event: Event }>()({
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
      compile: p.stay(({ _tag, ...build }) => scan({ ...build, compiled: true })),
      discover: p.stay(({ _tag, ...build }, { tests, expandFirst }) => {
        const discovered = { ...build, discovered: true }
        const current = expandFirst ? discovered : scan(discovered)
        return scan({ ...current, tests: [...tests] })
      }),
      exclude: p.stay(({ _tag, ...build }, { test }) => ({
        ...build,
        exclude: [...build.exclude, test],
      })),
      pass: p.stay(({ _tag, ...build }, { test }) =>
        scan({ ...build, passed: [...build.passed, test] }),
      ),
      fail: p.stay(({ _tag, ...build }, { test }) =>
        p.emit({ ...build, failed: [...build.failed, test] }, { _tag: "failure", test }),
      ),
    },
  },
})
