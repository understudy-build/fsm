<script lang="ts">
  import { untrack } from "svelte"

  import { useActor, useMachine } from "../../src/svelte.js"
  import { catalog, options, screen, type CatalogProps } from "./catalog.js"

  let props: CatalogProps = $props()
  const view = untrack(() =>
    "app" in props ? useActor(props.app) : useMachine(catalog, options(props.clock)),
  )
  const { query, hits, status, alert, type, retry } = $derived(screen(view.current))
</script>

<input aria-label="Search" value={query} oninput={(event) => type(event.currentTarget.value)} />
<output>{status}</output>
<ul>
  {#each hits as hit (hit)}
    <li>{hit}</li>
  {/each}
</ul>
{#if alert}
  <p role="alert">{alert} <button onclick={retry}>Retry</button></p>
{/if}
