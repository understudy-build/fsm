export type Block = { start: number; items: readonly string[]; style: string }

// Partition the source, not the matches. Filtering must not move a retained
// item to a different keyed list when earlier matches disappear.
export function blocks(names: readonly string[], include?: (name: string) => boolean) {
  const result: Block[] = []
  const size = 256
  for (let start = 0; start < names.length; start += size) {
    const group = names.slice(start, start + size)
    const items = include ? group.filter(include) : group
    if (!items.length) continue
    // Paint the first block immediately. Estimate one line per result for
    // skipped blocks, including the last partial block after filtering.
    const style = result.length
      ? `margin:0;content-visibility:auto;contain-intrinsic-block-size:${items.length}lh`
      : "margin:0"
    result.push({ start, items, style })
  }
  return result
}
