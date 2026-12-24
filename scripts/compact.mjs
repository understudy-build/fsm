import { readFileSync, readdirSync, writeFileSync } from "node:fs"

import { transformSync } from "esbuild"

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
  "watches",
  "services",
  "guard",
  "parent",
  "targets",
  "complete",
  "detach",
  "reconcile",
  "same",
  "sync",
  "enqueue",
  "commit",
  "taskName",
  "onStep",
  "accept",
  "ready",
  "stream",
  "retain",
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
]
const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
const mangleCache = Object.fromEntries(internal.map((key, i) => [key, alphabet[i]]))
const mangleProps = new RegExp("^(" + internal.join("|") + ")$")
for (const file of readdirSync("dist")) {
  if (!file.endsWith(".js")) continue
  const path = "dist/" + file
  const { code } = transformSync(readFileSync(path, "utf8"), { mangleProps, mangleCache })
  writeFileSync(path, code)
}
