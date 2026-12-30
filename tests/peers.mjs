import { execFileSync } from "node:child_process"
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Run the suite on the oldest frameworks that package.json accepts, then the React tests on the first
// React 19, in a copy of the checkout.
const { peerDependencies } = JSON.parse(readFileSync("package.json", "utf8"))
// The package check covers every TypeScript version.
const { typescript: _, ...frameworks } = peerDependencies
const oldest = (name) => {
  const [major, minor = 0, patch = 0] = frameworks[name].replace(/^(?:>=|\^)/, "").split(".")
  return [major, minor, patch].join(".")
}
const react = (version) => {
  const [major] = version.split(".")
  return [
    `react@${version}`,
    `react-dom@${version}`,
    `@types/react@${major}`,
    `@types/react-dom@${major}`,
  ]
}

const dir = mkdtempSync(join(tmpdir(), "fsm-peers-"))
const run = (command, ...args) => execFileSync(command, args, { cwd: dir, stdio: "inherit" })
try {
  const files = execFileSync("git", ["ls-files", "-z", "-co", "--exclude-standard"], {
    encoding: "utf8",
  })
  for (const file of files.split("\0").filter(Boolean)) cpSync(file, join(dir, file))
  // Svelte 5.7 accepts later releases of its printer, which reject the TypeScript it hands them.
  appendFileSync(join(dir, "pnpm-workspace.yaml"), "overrides:\n  svelte@5.7.0>esrap: 1.2.3\n")
  const check = (packages, ...tests) => {
    run("pnpm", "add", "--save-dev", ...packages)
    run("pnpm", "exec", "tsrs", "-p", "tsconfig.build.json", "--noEmit")
    run("pnpm", "exec", "vitest", "run", ...tests)
  }
  const { react: _react, ...others } = frameworks
  check([
    ...react(oldest("react")),
    ...Object.keys(others).map((name) => `${name}@${oldest(name)}`),
  ])
  check(react("19.0.0"), "react", "parallel-adapters", "network/frameworks")
} finally {
  rmSync(dir, { recursive: true, force: true })
}
