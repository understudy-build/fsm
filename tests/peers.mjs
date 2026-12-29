import { execFileSync } from "node:child_process"
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Run the suite on the oldest frameworks that package.json accepts, in a copy of the checkout.
const { peerDependencies } = JSON.parse(readFileSync("package.json", "utf8"))
// The package check covers every TypeScript version.
const { typescript: _, ...frameworks } = peerDependencies
const oldest = (name) => {
  const [major, minor = 0, patch = 0] = frameworks[name].replace(">=", "").split(".")
  return { major, version: [major, minor, patch].join(".") }
}
const react = oldest("react")
const packages = [
  ...Object.keys(frameworks).map((name) => `${name}@${oldest(name).version}`),
  `react-dom@${react.version}`,
  `@types/react@${react.major}`,
  `@types/react-dom@${react.major}`,
]

const dir = mkdtempSync(join(tmpdir(), "fsm-peers-"))
const run = (command, ...args) => execFileSync(command, args, { cwd: dir, stdio: "inherit" })
try {
  const files = execFileSync("git", ["ls-files", "-z", "-co", "--exclude-standard"], {
    encoding: "utf8",
  })
  for (const file of files.split("\0").filter(Boolean)) cpSync(file, join(dir, file))
  // Svelte 5.7 accepts later releases of its printer, which reject the TypeScript it hands them.
  appendFileSync(join(dir, "pnpm-workspace.yaml"), "overrides:\n  svelte@5.7.0>esrap: 1.2.3\n")
  run("pnpm", "add", "--save-dev", ...packages)
  run("pnpm", "exec", "tsrs", "-p", "tsconfig.build.json", "--noEmit")
  run("pnpm", "exec", "vitest", "run")
} finally {
  rmSync(dir, { recursive: true, force: true })
}
