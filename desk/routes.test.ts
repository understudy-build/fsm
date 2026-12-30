import assert from "node:assert/strict"
import { test } from "node:test"

import { inbox, link, route, type Route } from "./routes.ts"

const parse = (path: string) => route(new URL(path, "http://localhost"))
void test("restores ticket selection and exact search terms after sharing a link", () => {
  const target: Route = {
    account: "fern",
    screen: "inbox",
    id: 1042,
    filters: { filter: "urgent", page: 3, q: "Élodie & #12?" },
  }
  for (const match of [target, inbox("aster"), { account: "aster", screen: "outbox" } as const]) {
    assert.deepEqual(parse(link(match)), match)
  }
  assert.deepEqual(parse("/"), inbox("aster"))
})
void test("rejects ambiguous selections and invalid ticket, page, search and workspace parameters", () => {
  for (const path of [
    "/other/inbox",
    "/fern/outbox/3",
    "/aster/inbox/0",
    "/aster/inbox/1e3",
    "/aster/inbox/9007199254740993",
    "/fern/inbox?filter=admin",
    "/fern/inbox?page=1&page=2",
    "/fern/inbox?page=-1",
    "/fern/inbox?q=" + "a".repeat(121),
  ]) {
    assert.equal(parse(path), undefined, path)
  }
})
