// Changes src/ in one place at a time, in a copy, and runs the tests that reach the change.
// docs/development.md explains how to read the result.
export default {
  mutate: [
    "src/{work,nest,history,deadline,debounce,virtualClock,child,children,join,inbox,send,actor,session,lifetime,mount,regions}.ts",
    "src/{nodes,states,snapshot,storage,persister,asyncPersister}.ts",
  ],
  plugins: [
    "@stryker-mutator/vitest-runner",
    "@stryker-mutator/typescript-checker",
    "./tests/shard.mjs",
  ],
  testRunner: "vitest",
  // Coverage names the tests that reach a change, so nothing has to guess them from the imports.
  vitest: { configFile: "vitest.mutation.config.ts", related: false },
  // A change that does not compile says nothing about the tests. With the tests in the project,
  // each check takes three seconds instead of a quarter of one.
  checkers: ["shard", "typescript"],
  tsconfigFile: "tsconfig.build.json",
  // It adds a line on top of every file it covers, and tests read the lines of the examples.
  disableTypeChecks: "src/**/*.ts",
  concurrency: 4,
  // On top of one and a half times the unchanged run, for a machine that does other work too.
  timeoutMS: 30_000,
  ignorePatterns: ["artifacts", "tests/apps"],
  tempDirName: "artifacts/stryker",
  cleanTempDir: "always",
  incrementalFile: "artifacts/mutation/incremental.json",
  reporters: ["progress-append-only", "clear-text", "html", "json"],
  clearTextReporter: { reportTests: false, logTests: false, allowColor: false },
  htmlReporter: { fileName: "artifacts/mutation/report.html" },
  jsonReporter: { fileName: "artifacts/mutation/report.json" },
}
