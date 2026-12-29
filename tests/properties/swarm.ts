import * as fc from "fast-check"

/**
 * Give each run its own mix: half of the runs draw from every kind, and the others leave some kinds
 * out. A few kinds that repeat build up what a full mix keeps undoing, such as ten stays in one
 * visit. The full mix finds bugs where many kinds meet, so neither replaces the other.
 */
export function swarm<T, U>(
  kinds: readonly fc.WeightedArbitrary<T>[],
  use: (one: fc.Arbitrary<T>) => fc.Arbitrary<U>,
): fc.Arbitrary<U> {
  return fc
    .oneof(fc.constant([...kinds]), fc.subarray([...kinds], { minLength: 1 }))
    .chain((some) => use(fc.oneof(...some)))
}
