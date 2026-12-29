<script lang="ts">
  import Row from "./Row.svelte"
  import type { RowsProps } from "./rows.js"

  let { apps, show }: RowsProps = $props()
</script>

<ul>
  {#each apps as app, index (index)}
    <Row {app} {show} />
  {/each}
</ul>
