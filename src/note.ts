/**
 * What the library knows about an object that others can hold. It is a private field, which nobody
 * else can see or copy. V8 frees such an object hundreds of times as fast as the key of a WeakMap.
 * Each object takes one note, while it is new. One with 64 fields or more would get slow.
 */
export function notes<A extends object, B>(): {
  get: (target: A) => B | undefined
  set: (target: A, value: B) => void
} {
  // A constructor that returns another object makes its subclass add the field to that one.
  const Given = function (target: object) {
    return target
  } as unknown as new (target: object) => object
  class Note extends Given {
    #value: B
    constructor(target: A, value: B) {
      super(target)
      this.#value = value
    }
    static get(target: object) {
      return #value in target ? (target as Note).#value : undefined
    }
  }
  return { get: Note.get, set: (target, value) => void new Note(target, value) }
}
