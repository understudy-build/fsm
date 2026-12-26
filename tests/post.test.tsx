// @vitest-environment happy-dom
import { readFileSync } from "node:fs"

import { fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import { PostForm } from "../examples/post-form.js"

function open(save: (title: string) => Promise<void>) {
  const onSaved = vi.fn()
  render(<PostForm save={save} onSaved={onSaved} />)
  return { onSaved }
}
const title = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Title" })
const status = () => screen.getByRole("status").textContent
const press = () => fireEvent.click(screen.getByRole("button", { name: "Save" }))
const type = (value: string) => fireEvent.change(title(), { target: { value } })

afterEach(() => document.body.replaceChildren())

it("keeps a blank draft, clears the schema error on edit and saves the trimmed title", async () => {
  const titles: string[] = []
  const { onSaved } = open(async (title) => void titles.push(title))
  type("   ")
  press()
  await vi.waitFor(() => expect(status()).toBe("Add a title"))
  expect(title().value).toBe("   ")
  expect(titles).toEqual([])
  expect(onSaved).not.toHaveBeenCalled()
  type("  Field notes  ")
  expect(status()).toBe("")
  press()
  expect(status()).toBe("saving")
  await vi.waitFor(() => expect(status()).toBe("saved"))
  expect(titles).toEqual(["Field notes"])
  expect(onSaved).toHaveBeenCalledOnce()
})

it("keeps the title after a failed save, so that the user can edit it and retry", async () => {
  const save = vi.fn(async (_title: string) => {}).mockRejectedValueOnce(Error("offline"))
  const { onSaved } = open(save)
  type("Field notes")
  press()
  await vi.waitFor(() => expect(status()).toBe("The post was not saved"))
  expect(title().value).toBe("Field notes")
  expect(onSaved).not.toHaveBeenCalled()
  type("Field notes 2")
  expect(status()).toBe("")
  press()
  await vi.waitFor(() => expect(status()).toBe("saved"))
  expect(save).toHaveBeenLastCalledWith("Field notes 2", expect.anything())
  expect(onSaved).toHaveBeenCalledOnce()
})

it("is the form that the frameworks guide shows", () => {
  const [, shown] = /```tsx\n\/\/ post-form\.tsx\n([\s\S]*?)```/.exec(
    readFileSync("docs/frameworks.md", "utf8"),
  )!
  const source = readFileSync("examples/post-form.tsx", "utf8")
    .replace("../src/index.js", "@understudy-build/fsm")
    .replace("../src/react.js", "@understudy-build/fsm/react")
  const split = (text: string) => {
    const [imports, ...rest] = text.split("\n\nconst ")
    return {
      imports: imports!
        .split("\n")
        .filter(Boolean)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      body: rest.join("\n\nconst "),
    }
  }
  expect(split(shown!)).toEqual(split(source))
})
