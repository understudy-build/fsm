// @vitest-environment happy-dom
import { readFileSync } from "node:fs"

import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { HttpResponse } from "msw/http"
import { afterEach, expect, it, vi } from "vitest"

import { PostForm } from "../examples/post-form.js"
import { endpoint, network } from "./network/server.js"

network()

function open() {
  const posts = endpoint("post", "/api/posts")
  const onSaved = vi.fn()
  const { unmount } = render(<PostForm onSaved={onSaved} />)
  return { onSaved, posts, unmount }
}
const title = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Title" })
const status = () => screen.getByRole("status").textContent
const press = () => fireEvent.click(screen.getByRole("button", { name: "Save" }))
const type = (value: string) => fireEvent.change(title(), { target: { value } })

afterEach(cleanup)

it("keeps a blank draft, clears the schema error on edit and saves the trimmed title", async () => {
  const { onSaved, posts } = open()
  type("   ")
  press()
  await vi.waitFor(() => expect(status()).toBe("Add a title"))
  expect(title().value).toBe("   ")
  expect(posts.calls).toHaveLength(0)
  expect(onSaved).not.toHaveBeenCalled()
  type("  Field notes  ")
  expect(status()).toBe("")
  press()
  const request = await posts.call(0)
  expect(status()).toBe("saving")
  expect(JSON.parse(request.text)).toEqual({ title: "Field notes" })
  request.reply(new HttpResponse(null, { status: 201 }))
  await vi.waitFor(() => expect(status()).toBe("saved"))
  expect(onSaved).toHaveBeenCalledOnce()
})

it("keeps the title after a failed save, so that the user can edit it and retry", async () => {
  const { onSaved, posts } = open()
  type("  Field notes  ")
  press()
  const failed = await posts.call(0)
  failed.reply(new HttpResponse(null, { status: 503 }))
  await vi.waitFor(() => expect(status()).toBe("The post was not saved"))
  expect(title().value).toBe("Field notes")
  expect(onSaved).not.toHaveBeenCalled()
  type("Field notes 2")
  expect(status()).toBe("")
  press()
  const retry = await posts.call(1)
  expect(JSON.parse(retry.text)).toEqual({ title: "Field notes 2" })
  retry.reply(new HttpResponse(null, { status: 201 }))
  await vi.waitFor(() => expect(status()).toBe("saved"))
  expect(onSaved).toHaveBeenCalledOnce()
})

it("aborts the save when the form unmounts", async () => {
  const { posts, unmount } = open()
  type("Field notes")
  press()
  const request = await posts.call(0)
  unmount()
  await vi.waitFor(() => expect(request.signal.aborted).toBe(true))
})

it("shows the shared machine and the React and Solid forms in the frameworks guide", () => {
  const guide = readFileSync("docs/frameworks.md", "utf8")
  for (const file of ["post.ts", "post-form.tsx", "post-form-solid.tsx"]) {
    const source = readFileSync("examples/" + file, "utf8")
    expect(guide).toContain(source + "```")
  }
})
