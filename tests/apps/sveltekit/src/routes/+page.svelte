<script lang="ts">
  import { useMachine } from "@understudy-build/fsm/svelte"

  import { places } from "../places"

  const { data } = $props()
  const view = useMachine(places, {
    // The city of the first load. A later one does not restart the machine.
    // svelte-ignore state_referenced_locally
    initial: { state: "loading", data: { city: data.city } },
  })
</script>

<main>
  <output>
    {view.current.match({
      loading: ({ data }) => `Loading ${data.city}`,
      ready: ({ data }) => `${data.place}: ${data.votes}`,
      failed: () => "Failed",
    })}
  </output>
  <button
    type="button"
    disabled={view.current.state !== "ready"}
    onclick={() => view.current.send.vote?.()}
  >
    Vote
  </button>
</main>
