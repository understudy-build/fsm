<script lang="ts">
  import { untrack } from "svelte"

  import { useActor } from "../src/svelte.js"
  import type { makeLamp } from "./lamp.js"

  let { lamp }: { lamp: ReturnType<typeof makeLamp>["lamp"] } = $props()
  const label = useActor(
    untrack(() => lamp),
    (state) => ({ text: state.state }),
  )
  export function readLabel() {
    return label.current
  }
</script>

<button onclick={() => lamp.attempt("toggle")}>{label.current.text}</button>
