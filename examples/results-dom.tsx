/** @jsxImportSource @understudy-build/fsm/dom */
import type { Block } from "./results.js"

export function Results({ groups }: { groups: readonly Block[] }) {
  return (
    <div role="list" style="margin-block:1em">
      {groups.map((group) => (
        <ul key={group.start} role="presentation" style={group.style}>
          {group.items.map((name) => (
            <li key={name} role="listitem">
              {name}
            </li>
          ))}
        </ul>
      ))}
    </div>
  )
}
