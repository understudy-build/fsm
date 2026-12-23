<script lang="ts">
  import { untrack } from "svelte"

  let { open }: { open: () => object } = $props()
  export const held = untrack(() => open())
</script>
