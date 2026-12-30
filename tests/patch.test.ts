// @vitest-environment happy-dom
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { fireEvent, screen } from "@testing-library/dom"
import * as f from "@understudy-build/fsm"
import * as dom from "@understudy-build/fsm/dom"
import { inspect } from "@understudy-build/fsm/dom/inspect"
import * as debug from "@understudy-build/fsm/dom/jsx-dev-runtime"
import * as runtime from "@understudy-build/fsm/dom/jsx-runtime"
import { transformSync } from "esbuild"
import { expect, it } from "vitest"

import { coverage } from "../src/compiler/coverage.js"
import { lower } from "../src/compiler/lower.js"
import type { States } from "../src/compiler/states.js"

const imports = new Map<string, unknown>([
  ["@understudy-build/fsm", f],
  ["@understudy-build/fsm/dom", dom],
  ["@understudy-build/fsm/dom/jsx-runtime", runtime],
  ["@understudy-build/fsm/dom/jsx-dev-runtime", debug],
])
type App = { close: () => void; advance: () => void; finish: () => void }

// Exercise the optimized and conservative transforms against exactly the
// same source, actor and DOM implementation.
function mount(code: string, options: { optimize: boolean; edit?: (states: States) => void }) {
  const root = mkdtempSync(resolve(".test-patch-"))
  writeFileSync(
    resolve(root, "tsconfig.json"),
    JSON.stringify({
      extends: "../tsconfig.json",
      include: ["*.tsx"],
      compilerOptions: { jsxImportSource: "@understudy-build/fsm/dom" },
    }),
  )
  const file = resolve(root, "app.tsx")
  writeFileSync(file, code)
  const analysis = coverage(root)
  try {
    expect(analysis.check(file)).toEqual([])
    const states = analysis.states(file)
    for (const view of states.values()) options.edit?.(view)
    const source = lower(code, {
      file,
      resources: analysis.resources(file),
      states,
      optimize: options.optimize,
      factories: new Set(),
    })
    const js = transformSync(source, { loader: "tsx", jsx: "automatic", format: "cjs" }).code
    const module = { exports: {} as App }
    // Evaluating only the source written in this test, after compilation.
    // eslint-disable-next-line typescript/no-implied-eval
    new Function("module", "exports", "require", js)(module, module.exports, (name: string) =>
      imports.get(name),
    )
    return module.exports
  } finally {
    analysis.close()
    rmSync(root, { recursive: true, force: true })
  }
}

const save = `
import * as f from "@understudy-build/fsm"
import { actor, batch, mount } from "@understudy-build/fsm/dom"
const session = f.actor(f.machine("idle", {
  idle:{submit:"saving"},
  saving:{fail:"failed",done:"saved"},
  failed:{retry:"saving"},
  saved:{},
}))
function Save(){
  const view = (actor(session))
  const { submit, retry: repeat } = view.send
  return <section>
    {submit && <button onClick={submit}>Save</button>}
    {repeat && <button onClick={repeat}>Retry</button>}
    <output>{view.state === "saving" ? "Saving…" : view.state === "saved" ? "Saved" : ""}</output>
  </section>
}
export const advance = () => batch(()=>{
  session.view.send.submit?.()
  session.view.send.fail?.()
})
export const finish = ()=>session.view.send.done?.()
const unmount=mount(document.body,()=> <Save/>)
export function close() { unmount(); session.stop() }
`

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
it.each([true, false])(
  "retains output and renews Retry across visits (optimize=%s)",
  (optimize) => {
    const app = mount(save, { optimize })
    const status = screen.getByRole("status")
    function state(label: string, indices: number[]) {
      expect(screen.getByRole("status")).toBe(status)
      expect(status.textContent).toBe(label)
      const patches = inspect(status)!.commit.patches
      expect(patches.map((p) => p.indices)).toEqual(optimize ? [indices] : [])
    }
    try {
      state("", [0, 1, 2])
      click("Save")
      state("Saving…", [0, 2])
      app.advance()
      state("", [1, 2])
      click("Retry")
      state("Saving…", [1, 2])
      app.finish()
      state("Saved", [2])
    } finally {
      app.close()
    }
  },
)

it("chooses a patch for the observed snapshots across a batch", () => {
  const app = mount(save, { optimize: true })
  try {
    app.advance()
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull()
    const status = screen.getByRole("status")
    expect(inspect(status)!.commit.patches[0]!.indices).toEqual([0, 1])
    click("Retry")
    expect(status.textContent).toBe("Saving…")
  } finally {
    app.close()
  }
})

it.each([
  ["a missing state", (states: States) => states.delete("failed")],
  ["different action availability", (states: States) => states.get("failed")!.delete("retry")],
] as const)("synchronizes both sides of %s before trusting another patch", (_, edit) => {
  const app = mount(save, { optimize: true, edit })
  try {
    const status = screen.getByRole("status")
    const reason = () => inspect(status)!.commit.patches[0]!.reason
    app.advance()
    expect(reason()).toContain("outside the compiled plan")
    click("Retry")
    expect(status.textContent).toBe("Saving…")
    expect(reason()).toContain("outside the compiled plan")
    app.finish()
    expect(reason()).toBeUndefined()
    expect(status.textContent).toBe("Saved")
  } finally {
    app.close()
  }
})

const counter = `
import * as f from "@understudy-build/fsm"
import { machine, mount } from "@understudy-build/fsm/dom"
const count = f.machine({state:"active", data:0}, {
  active:f.on(f.data<number>,{
    more:f.to("active",n=>n+1),
    finish:"done"
  }),
  done:{},
})
function Count(){
  const view = machine(count)
  const {state: label, send} = view
  if(label === "done") return <output>Finished</output>
  return <section>
    <button onClick={send.more}>Add</button>
    <button onClick={send.finish}>Finish</button>
    <output>{label === "active" ? "Count" : ""} {view.data}</output>
  </section>
}
export const close=mount(document.body,()=> <Count/>)
`

it.each([true, false])(
  "renews sends and data during a same-state visit without replacing the field (optimize=%s)",
  (optimize) => {
    const app = mount(counter, { optimize })
    const field = screen.getByRole("button", { name: "Add" })
    const status = screen.getByRole("status")
    try {
      field.focus()
      fireEvent.click(field)
      fireEvent.click(field)
      expect(document.activeElement).toBe(field)
      expect(status.textContent).toBe("Count 2")
      if (optimize) expect(inspect(status)!.commit.patches[0]!.indices).toEqual([])
      click("Finish")
      expect(field.isConnected).toBe(false)
      expect(screen.getByRole("status").textContent).toBe("Finished")
    } finally {
      app.close()
    }
  },
)

it("compares against the last committed controls after an aborted preparation", () => {
  const abort = save
    .replace("</section>", "<span>{format(view.state)}</span></section>")
    .replace(
      "function Save()",
      `function format(state:string){
    if (state==="failed") throw new Error("Cannot display failure")
    return state
  }
  function Save()`,
    )
    .replace("session.view.send.done?.()", "session.view.send.retry?.()")
  const app = mount(abort, { optimize: true })
  const status = screen.getByRole("status")
  const initial = inspect(status)!.commit
  try {
    expect(app.advance).toThrow("Cannot display failure")
    expect(inspect(status)!.commit).toBe(initial)
    expect(screen.getByRole("button", { name: "Save" })).toBeDefined()
    app.finish()
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull()
    expect(status.textContent).toBe("Saving…")
    expect(inspect(status)!.commit.patches[0]!.indices).toEqual([0, 2])
  } finally {
    app.close()
  }
})

it.each([true, false])(
  "preserves negated action guards and opaque expressions beside numeric labels (optimize=%s)",
  (optimize) => {
    const code = save.replace(
      "return <section>",
      `
    const { state: current } = view
    const available = !!repeat
    const stage = current !== "saved" ? 0 : 1
    return <section>
      <button disabled={!available}>Details</button>
      <small>{stage}</small>
      <strong>{current.toUpperCase()}</strong>
  `,
    )
    const app = mount(code, { optimize })
    try {
      const details = screen.getByRole<HTMLButtonElement>("button", { name: "Details" })
      expect(details.disabled).toBe(true)
      const label = screen.getByText("0")
      app.advance()
      expect(details.disabled).toBe(false)
      expect(screen.getByText("FAILED")).toBeDefined()
      click("Retry")
      expect(details.disabled).toBe(true)
      app.finish()
      expect(label.textContent).toBe("1")
      expect(screen.getByText("SAVED")).toBeDefined()
    } finally {
      app.close()
    }
  },
)

it("uses direct code for a single decision", () => {
  const app = mount(counter.replace('{label === "active" ? "Count" : ""} ', ""), { optimize: true })
  try {
    click("Add")
    const status = screen.getByRole("status")
    expect(status.textContent).toBe("1")
    expect(inspect(status)!.commit.patches).toEqual([])
    click("Finish")
    expect(screen.getByRole("status").textContent).toBe("Finished")
  } finally {
    app.close()
  }
})

it("retains live controls when a workflow exceeds one action mask", () => {
  const steps = Array.from({ length: 34 }, (_, i) => i)
  const app = mount(
    `
    import * as f from "@understudy-build/fsm"
    import { machine, mount } from "@understudy-build/fsm/dom"
    const flow=f.machine("step0", {
      ${steps.map((i) => `step${i}: { next${i}: "step${(i + 1) % steps.length}" }`).join(",")}
    })
    function Workflow() {
      const current = machine(flow)
      return <section>
        <output>{current.state}</output>
        ${steps.map((i) => `{current.send.next${i} && <button onClick={current.send.next${i}}>Step ${i}</button>}`).join("\n")}
      </section>
    }
    export const close=mount(document.body,()=> <Workflow/>)
  `,
    { optimize: true },
  )
  const status = screen.getByRole("status")
  try {
    for (const step of steps) {
      expect(status.textContent).toBe("step" + step)
      click("Step " + step)
    }
    expect(status.textContent).toBe("step0")
    expect(inspect(status)!.commit.patches[0]!.reason).toContain("full synchronization")
  } finally {
    app.close()
  }
})

it("keeps cheap decisions direct when a state index would outweigh the work it saves", () => {
  const app = mount(
    `
    import * as f from "@understudy-build/fsm"
    import { machine, mount } from "@understudy-build/fsm/dom"
    const toggle = f.machine("open", {
      open: {toggle: "a_long_state_name_that_only_appears_in_the_machine_definition"},
      a_long_state_name_that_only_appears_in_the_machine_definition: {toggle: "open"},
    })
    function Toggle() {
      const current = machine(toggle)
      return <button aria-pressed={current.state === "open"} onClick={current.send.toggle}>{current.state}</button>
    }
    export const close = mount(document.body, () => <Toggle/>)
  `,
    { optimize: true },
  )
  try {
    const button = screen.getByRole("button", { name: "open", pressed: true })
    fireEvent.click(button)
    expect(button.textContent).toContain("a_long_state")
    expect(button.getAttribute("aria-pressed")).toBe("false")
    expect(inspect(button)!.commit.patches).toEqual([])
  } finally {
    app.close()
  }
})

function cycle(controls: string, count: number) {
  const steps = Array.from(
    { length: count },
    (_, i) => `s${i}: {next:"s${(i + 1) % count}", back:"s${(i + count - 1) % count}"}`,
  )
  return `
    import * as f from "@understudy-build/fsm"
    import { machine, mount } from "@understudy-build/fsm/dom"
    const flow = f.machine("s0", { ${steps.join(",")} })
    function Steps() {
      const current = machine(flow)
      return <section>
        <button onClick={current.send.next}>Next</button>
        <button onClick={current.send.back}>Back</button>
        <output>{current.state}</output>
        ${controls}
      </section>
    }
    export const close = mount(document.body, () => <Steps/>)
  `
}

it("synchronizes dense decisions in order even below the row cap", () => {
  const app = mount(
    cycle(
      `<span>{current.state === "s0" ? "start" : current.state}</span>
    <strong>{current.state === "s1" ? "second" : current.state}</strong>`,
      16,
    ),
    { optimize: true },
  )
  try {
    click("Next")
    expect(screen.getByText("second")).toBeDefined()
    const status = screen.getByRole("status")
    expect(inspect(status)!.commit.patches[0]).toMatchObject({
      indices: [0, 1, 2],
      reason: expect.stringContaining("full synchronization"),
    })
    click("Back")
    expect(screen.getByText("start")).toBeDefined()
  } finally {
    app.close()
  }
})

it("applies shared sparse patches in both directions across a large set of outputs", () => {
  const count = 16
  const bits = Array.from({ length: 4 }, (_, bit) => {
    let value = "false"
    for (let i = 0; i < count; i++)
      if (i & (1 << bit)) value = `current.state === "s${i}" ? true : ${value}`
    return `<button aria-pressed={${value}}>Bit ${bit}</button>`
  })
  const app = mount(cycle(bits.join(""), count), { optimize: true })
  try {
    const status = screen.getByRole("status")
    let previous = 0
    for (const direction of ["Next", "Back"]) {
      for (let step = 0; step < count; step++) {
        click(direction)
        const next = (previous + (direction === "Next" ? 1 : -1) + count) % count
        const indices = [0]
        for (let bit = 0; bit < bits.length; bit++) {
          const mask = 1 << bit
          if ((previous ^ next) & mask) indices.push(bit + 1)
          expect(
            screen.getByRole("button", { name: "Bit " + bit, pressed: !!(next & mask) }),
          ).toBeDefined()
        }
        expect(status.textContent).toBe("s" + next)
        expect(inspect(status)!.commit.patches[0]!.indices).toEqual(indices)
        previous = next
      }
    }
  } finally {
    app.close()
  }
})
