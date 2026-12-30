import { isDeepStrictEqual } from "node:util"

import { expect } from "vitest"

/** `toEqual` for a comparison after every command. It costs less as long as the two are equal. */
export function same(seen: unknown, wanted: unknown) {
  if (!isDeepStrictEqual(seen, wanted)) expect(seen).toEqual(wanted)
}
