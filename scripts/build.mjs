import { execFileSync } from "node:child_process"
import { chmodSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { build, transformSync } from "esbuild"

// These keys belong exclusively to internal compiler and session objects. Never
// add a service option, public plan field, user event, or framework property.
// Use the same names across ESM files so tree shaking still works per export.
const internal = [
  "routes",
  "jobs",
  "timers",
  "flow",
  "interrupt",
  "owner",
  "control",
  "report",
  "notify",
  "handles",
  "session",
  "listeners",
  "queue",
  "opts",
  "services",
  "parent",
  "targets",
  "complete",
  "detach",
  "idle",
  "closing",
  "enqueue",
  "commit",
  "prepare",
  "onStep",
  "accept",
  "ready",
  "fresh",
  "mount",
  "controller",
  "entry",
  "scope",
  "promise",
  "end",
  "open",
  "close",
  "request",
  "outcome",
  "waited",
  "waiters",
  "inbox",
  "cursor",
  "turn",
  "actions",
  "owns",
  "deliveries",
  "carries",
  "inferred",
  "adopt",
  "prime",
  "hooks",
  "choice",
  "unbound",
  "lifetime",
  "handlers",
  "listener",
  "Inbox",
  "waiting",
]

rmSync("dist", { recursive: true, force: true })

const tsrs = resolve("node_modules/.bin", process.platform === "win32" ? "tsrs.cmd" : "tsrs")
for (const config of ["tsconfig.build.json", "tsconfig.tool.json", "tsconfig.compiler.json"]) {
  execFileSync(tsrs, ["-p", config], { stdio: "inherit" })
}

// Keep source map encoding in the compiler. Runtime consumers install no tools.
const codec = readFileSync("node_modules/@jridgewell/sourcemap-codec/LICENSE", "utf8")
await build({
  entryPoints: ["dist/compiler/map.js"],
  outfile: "dist/compiler/map.js",
  allowOverwrite: true,
  bundle: true,
  format: "esm",
  target: "es2022",
  banner: { js: `/*! @jridgewell/sourcemap-codec\n${codec}\n*/` },
})

// The inspector ships as one file. It carries the drawing code of figure, so an app installs
// nothing else, and shares the modules of the library with the app that it looks at.
const figure = "node_modules/@understudy-build/figure/"
const { name, version } = JSON.parse(readFileSync(figure + "package.json", "utf8"))
const license = readFileSync(figure + "LICENSE.md", "utf8").trim()
await build({
  entryPoints: ["dist/visual/index.js"],
  outfile: "dist/visual/index.js",
  allowOverwrite: true,
  bundle: true,
  format: "esm",
  target: "es2022",
  plugins: [
    {
      name: "library",
      setup(builder) {
        builder.onResolve({ filter: /^\.\.\// }, ({ path, resolveDir }) =>
          resolveDir === resolve("dist/visual") ? { path, external: true } : undefined,
        )
      },
    },
  ],
  banner: { js: `/*! Contains ${name} ${version}\n\n${license}\n*/` },
})
const kept = /^(source|index\.js|index\.d\.ts|graph\.d\.ts)$/
for (const file of readdirSync("dist/visual")) if (!kept.test(file)) rmSync("dist/visual/" + file)
chmodSync("dist/visual/source/cli.js", 0o755)

const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
const mangleCache = Object.fromEntries(
  internal.map((key, i) => [key, i < 52 ? alphabet[i] : "$" + alphabet[i - 52]]),
)
const mangleProps = new RegExp("^(" + internal.join("|") + ")$")
for (const file of readdirSync("dist")) {
  // The plugin talks to Vite and tsrs using their own property names.
  if (!file.endsWith(".js") || file === "vite.js" || file === "check.js") continue
  const path = "dist/" + file
  const { code } = transformSync(readFileSync(path, "utf8"), { mangleProps, mangleCache })
  writeFileSync(path, code)
}
