import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { within, fireEvent } from "@testing-library/dom"
import { Window } from "happy-dom"

const page = new Window()
const document = page.document
document.write(readFileSync("artifacts/corpus.html", "utf8"))
// Run only the locally compiled module. The Markdown text is serialized as data.
globalThis.document = document
await import(
  "data:text/javascript;base64," +
    Buffer.from(document.querySelector("script").textContent).toString("base64")
)
const ui = within(document.body)
const by = (role, name) => ui.getByRole(role, { name })
const click = (name) => fireEvent.click(by("button", name))
const choose = (element, value) => fireEvent.change(element, { target: { value } })
const search = by("searchbox", "Find case")
const cases = by("combobox", "Case"),
  runs = by("combobox", "Run")
assert.match(ui.getByRole("heading").textContent, /build pipeline/)
click("Last")
assert.ok(ui.getByText(/B is reported. Packaging continues/))
click("Previous")
assert.ok(ui.getByText(/Packaging starts before either test/))
choose(runs, "Reversed")
click("Last")
assert.ok(ui.getByText(/Packaging waits/))
fireEvent.input(search, { target: { value: "nothing like this" } })
assert.ok(cases.disabled)
fireEvent.input(search, { target: { value: "queued-document" } })
assert.equal(cases.value, "autosave/queued-document")
click("First")
click("Next event")
assert.ok(ui.getByText(/"_tag": "write"/))
fireEvent.input(search, { target: { value: "" } })
const index = JSON.parse(readFileSync("corpus/source.json", "utf8"))
const timeline = by("navigation", "Events")
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const paths = Array.from(cases.options, (item) => item.value)
assert.deepStrictEqual(paths.toSorted(compare), Object.keys(index).toSorted(compare))
let count = 0,
  events = 0
for (const path of paths) {
  choose(cases, path)
  assert.ok(ui.getByText(/^TypeScript model · /))
  const names = Array.from(runs.options, (item) => item.value)
  assert.deepStrictEqual(names.toSorted(compare), Object.keys(index[path].runs).toSorted(compare))
  for (const name of names) {
    choose(runs, name)
    assert.equal(runs.value, name)
    assert.ok(ui.getByRole("heading").textContent)
    for (const item of within(timeline).getAllByRole("button")) {
      fireEvent.click(item)
      assert.equal(item.getAttribute("aria-current"), "step")
      events++
    }
    count++
  }
}
console.log(
  "Offline inspector stepped through",
  events,
  "events in",
  count,
  "runs and passed navigation and search checks",
)
await page.happyDOM.close()
