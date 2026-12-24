import { expect, expectTypeOf, test } from "vitest"

import { createPicker } from "../examples/picker.js"

type User = { name: string }
type City = { place: string; country: string }

test("one picker serves items of any type, and each caller keeps its own", async () => {
  const users = createPicker<User>(async (query) => [{ name: query }, { name: "Ada" }])
  await users.view.send.type?.("Grace").tasks.search
  const found = users.view
  if (!found.is("open")) throw Error("expected the users that were found")
  found.send.pick(found.data[1]!)
  const user = users.view
  if (!user.is("picked")) throw Error("expected a picked user")
  expectTypeOf(user.data).toEqualTypeOf<User>()
  expect(user.data).toEqual({ name: "Ada" })

  const paris: City = { place: "Paris", country: "France" }
  const cities = createPicker(async () => [paris])
  await cities.view.send.type?.("Par").tasks.search
  cities.view.send.pick?.(paris)
  const city = cities.view
  if (!city.is("picked")) throw Error("expected a picked city")
  expectTypeOf(city.data).toEqualTypeOf<City>()
  expect(city.data.country).toBe("France")
  users.stop()
  cities.stop()
})

test("the last query wins", async () => {
  const replies = new Map<string, (items: number[]) => void>()
  const app = createPicker<number>((query) => new Promise((resolve) => replies.set(query, resolve)))
  const first = app.view.send.type?.("1")
  const second = app.view.send.type?.("12")
  replies.get("12")!([12])
  replies.get("1")!([1])
  expect(await first?.tasks.search).toEqual({ status: "cancelled" })
  expect(await second?.tasks.search).toEqual({ status: "done", value: [12] })
  expect(app.get()).toEqual({ state: "open", data: [12] })
  app.stop()
})
