import { execFileSync, spawn } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { chromium } from "playwright"

// Install the packed library in a server-rendered app, build it, and use it in a browser. Then edit
// its files while the development server runs.

const apps = {
  next: { screen: "app/screen.tsx", machine: "app/places.ts" },
  "react-start": { screen: "src/screen.tsx", machine: "src/places.ts" },
  nuxt: { screen: "app/app.vue", machine: "app/places.ts" },
  sveltekit: { screen: "src/routes/+page.svelte", machine: "src/places.ts" },
  "solid-start": { screen: "src/screen.tsx", machine: "src/places.ts" },
}
const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(apps)
const browser = await chromium.launch()

function assert(value, message) {
  if (!value) throw new Error(message)
}
/** Wait until `read` returns something true. */
async function until(read, message, ms = 30_000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value) return value
    assert(Date.now() < end, typeof message === "function" ? message() : message)
    await sleep(50)
  }
}
async function freePort() {
  const server = createServer()
  await new Promise((done) => server.listen(0, done))
  const { port } = server.address()
  await new Promise((done) => server.close(done))
  return port
}

/** Run a script of the app, and hand its address and log to `use`. */
async function serve(dir, script, use) {
  const port = await freePort()
  // Its own process group, so that the servers that it starts stop with it.
  const child = spawn("pnpm", ["run", script], {
    cwd: dir,
    detached: true,
    env: { ...env, PORT: String(port) },
  })
  let log = ""
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => (log += text))
  const url = `http://localhost:${port}/`
  try {
    let answer
    await until(
      async () => {
        assert(child.exitCode === null, `${script} stopped`)
        const response = await fetch(url).catch((/** @type {unknown} */ cause) => {
          answer = cause instanceof Error ? (cause.cause ?? cause) : cause
        })
        if (response && !response.ok) answer = `${response.status} ${await response.text()}`
        return response?.ok
      },
      () => `${script} does not answer: ${answer}`,
    )
    await use(url)
    assert(!log.includes("A task ran on the server"), "The server started a task")
  } catch (cause) {
    console.error(log)
    throw cause
  } finally {
    if (child.pid && child.exitCode === null) process.kill(-child.pid)
  }
}

/** Open the page as a user does, and fail on anything that it logs as an error or a warning. */
async function open(url) {
  const html = await (await fetch(url)).text()
  // Frameworks can put a comment between two texts.
  const text = html.replaceAll(/<!--.*?-->/g, "")
  assert(/<output[^>]*>\s*Loading Lyon\s*<\/output>/.test(text), `Wrong server markup: ${html}`)

  const page = await browser.newPage()
  const problems = []
  page.on("pageerror", (error) => problems.push(String(error)))
  page.on("console", (line) => {
    if (line.type() === "error" || line.type() === "warning") problems.push(line.text())
  })
  // Hydration has to take over the element that the server sent.
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      globalThis.served = document.querySelector("output")
      if (globalThis.served) observer.disconnect()
    }).observe(document, { childList: true, subtree: true })
  })
  await page.goto(url)
  const shows = (text) =>
    until(
      async () => (await page.locator("output").textContent({ timeout: 5_000 })).trim() === text,
      `The page does not show ${text}`,
    )
  return { page, problems, shows }
}
const alone = (page) => page.evaluate(() => globalThis.screens === 1)

async function production(url) {
  const { page, problems, shows } = await open(url)
  await shows("Fourvière: 0")
  assert(
    await page.evaluate(() => globalThis.served === document.querySelector("output")),
    "Hydration replaced the markup of the server",
  )
  await page.getByRole("button", { name: "Vote" }).click()
  await shows("Fourvière: 1")
  assert(await alone(page), "Work runs twice, or not at all")
  assert(problems.length === 0, problems.join("\n"))
  await page.close()
}

async function development(url, { dir, screen, machine }) {
  const { page, problems, shows } = await open(url)
  const edit = (file, from, to) => {
    const path = join(dir, file)
    const source = readFileSync(path, "utf8")
    assert(source.includes(from), `${file} has no ${from}`)
    writeFileSync(path, source.replace(from, to))
  }
  await shows("Fourvière: 0")
  await page.getByRole("button", { name: "Vote" }).click()
  await shows("Fourvière: 1")
  await page.evaluate(() => (globalThis.kept = true))

  edit(screen, "Vote\n", "Vote now\n")
  const button = page.getByRole("button", { name: "Vote now" })
  await button.waitFor()
  await until(() => alone(page), "The edit left work behind, or none")

  edit(machine, "votes + 1", "votes + 10")
  const votes = async () => Number((await page.locator("output").textContent()).split(": ")[1])
  await until(async () => {
    const before = await votes()
    if (Number.isNaN(before)) return false
    await button.click()
    return (await votes()) === before + 10
  }, "The page still runs the machine from before the edit")
  await until(() => alone(page), "The edit left work behind, or none")
  assert(await page.evaluate(() => globalThis.kept), "An edit reloaded the page")
  assert(problems.length === 0, problems.join("\n"))
  await page.close()
}

const env = {
  ...process.env,
  NEXT_TELEMETRY_DISABLED: "1",
  NUXT_TELEMETRY_DISABLED: "1",
}
const root = mkdtempSync(join(tmpdir(), "fsm-apps-"))
const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, env, stdio: "inherit" })
try {
  const tarball = join(root, "fsm.tgz")
  run(".", "pnpm", "pack", "--out", tarball)
  for (const name of names) {
    const { screen, machine } = apps[name]
    const dir = join(root, name)
    const from = resolve("tests/apps")
    cpSync(join(from, name), dir, { recursive: true })
    cpSync(join(from, "places.ts"), join(dir, machine))
    cpSync(join(from, "pnpm-workspace.yaml"), join(dir, "pnpm-workspace.yaml"))
    run(dir, "pnpm", "add", tarball)
    run(dir, "pnpm", "run", "build")
    await serve(dir, "start", production)
    await serve(dir, "dev", (url) => development(url, { dir, screen, machine }))
    console.log(`${name} passed`)
  }
} finally {
  await browser.close()
  rmSync(root, { recursive: true, force: true })
}
