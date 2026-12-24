#!/usr/bin/env node
import { realpathSync } from "node:fs"
import { parseArgs } from "node:util"

import { compiler } from "./compiler.js"
import { project } from "./project.js"
import { serve } from "./serve.js"

const usage = `Usage: fsm-visual [directory] [--port 4700] [--editor vscode://file{file}:{line}]

Let the inspector of @understudy-build/fsm/visual read and edit the machines of a directory.
It answers pages served from this machine only, and writes no file outside the directory.`

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: "string", default: "4700" },
      editor: { type: "string", default: "vscode://file{file}:{line}" },
      help: { type: "boolean", short: "h" },
    },
  })
  if (values.help) console.log(usage)
  else {
    const port = Number(values.port)
    if (!Number.isInteger(port) || port < 0 || port > 65535)
      throw new Error(`Invalid port: ${values.port}`)
    const root = realpathSync(positionals[0] ?? ".")
    const respond = project(await compiler(root), { root, editor: values.editor })
    const { port: open } = await serve(respond, { port })
    console.log(
      `Editing the machines of ${root}, on http://127.0.0.1:${open}. Press Ctrl+C to stop.`,
    )
  }
} catch (cause) {
  const { code, message } = cause as NodeJS.ErrnoException
  console.error(
    code === "EADDRINUSE"
      ? "The port is taken. Is the editor open already? Pass --port to use another."
      : message,
  )
  process.exitCode = 1
}
