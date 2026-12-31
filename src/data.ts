import { shape } from "./edge.js"

/** The type argument of an instantiation expression survives on its return signature.
 * The private shape distinguishes a declaration from a user function. */
export type Marker<I = never> = { readonly [shape]: { readonly accepts?: readonly [I] } }
export type DataType<S, I = never> = ((value: never) => S) & Marker<I>

// The first signature diagnoses data<T>() and lets the surrounding row keep T.
// The last signature carries T for inference from the valid data<T> expression.
type DataDeclaration = {
  <S>(...args: [] & { readonly "Use f.data<T> without parentheses": never }): DataType<S>
  <S>(value: never): S
} & Marker

// Keep the computed symbol keys inside the pure calls so each declaration can tree-shake.
/** Use data<T> alone for a terminal state or with on(data<T>, events). */
export const data: DataDeclaration = /* @__PURE__ */ (() =>
  Object.freeze(Object.assign(<S>(value?: S) => value, { [shape]: {} })))()
