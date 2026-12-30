// @vitest-environment happy-dom
import { resolve } from "node:path"

import { fireEvent, screen } from "@testing-library/dom"
import { build } from "vite"
import { beforeAll, expect, it } from "vitest"

import { fsm } from "../src/vite.js"
import type { open } from "./control.js"

let mount: typeof open
beforeAll(async () => {
  const entry = resolve(import.meta.dirname, "control.tsx")
  const built = await build({
    configFile: false,
    plugins: [fsm()],
    logLevel: "silent",
    resolve: { tsconfigPaths: import.meta.env.MODE !== "dist" },
    define: { "process.env.NODE_ENV": '"production"' },
    build: { write: false, lib: { entry, formats: ["iife"], name: "demo" } },
  })
  if (!Array.isArray(built) || !built[0]) throw new Error("Missing browser bundle")
  // Only the local, type-checked fixture executes here.
  // eslint-disable-next-line typescript/no-implied-eval
  mount = new Function(built[0].output[0].code + "\nreturn demo.open")()
})

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }))
}

it("resumes after the switch on a conditional break, preserving live owners until the guard changes", () => {
  const app = mount("guard")
  try {
    const waiting = screen.getByRole("status")
    click("Tick 0")
    expect(screen.getByRole("status")).toBe(waiting)
    expect(app.disposed).toEqual([])
    click("Tick 1")
    expect(app.disposed).toEqual(["Waiting"])
    click("Show details")
    click("Hide details")
    click("Start")
    click("Finish")
    expect(screen.getByRole("status").textContent).toBe("Done")
  } finally {
    app.close()
  }
  expect(app.disposed).toEqual(["Waiting", "Done"])
})

it.each([
  {
    screen: "factory",
    name: "preserves the factory receiver and arguments in an arrow component",
    steps: ["Next job", "Start", "Finish"],
  },
  {
    screen: "group",
    name: "falls through grouped labels into a shared case and follows its break",
    steps: ["Next", "Start", "Finish"],
  },
  {
    screen: "nested",
    name: "resumes outside nested guards without capturing a shadowed name",
    steps: ["Next", "Start", "Run", "Finish"],
  },
  {
    screen: "switch",
    name: "leaves the innermost switch before evaluating the outer break",
    steps: ["Even", "Odd", "Start", "Finish"],
  },
] as const)("$name", ({ screen: example, steps }) => {
  const app = mount(example)
  try {
    for (const step of steps) click(step)
    expect(screen.getByRole("status").textContent).toBe("Done")
  } finally {
    app.close()
  }
})
