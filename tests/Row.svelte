<script lang="ts">
  import { untrack } from "svelte"

  import { useActor } from "../src/svelte.js"
  import type { RowProps } from "./rows.js"

  let { app, show }: RowProps = $props()
  const view = useActor(untrack(() => app))
  const total = useActor(
    untrack(() => app),
    ({ data }) => data.total,
  )
</script>

<li>
  <button onclick={() => view.current.send.pick()}>{show("row", view.current.data.picks)}</button>
  <output>{show("total", total.current)}</output>
</li>
