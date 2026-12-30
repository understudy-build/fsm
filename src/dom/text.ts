export function scalar(value: unknown) {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return String(value)
  throw new TypeError("Expected a text or attribute value")
}

export function content(value: unknown): string {
  if (typeof value === "string") return value
  if (value == null || typeof value === "boolean") return ""
  if (Array.isArray(value)) return value.map(content).join("")
  if (value instanceof Node)
    throw new TypeError("Use a JSX conditional or keyed map for changing nodes")
  return scalar(value)
}
