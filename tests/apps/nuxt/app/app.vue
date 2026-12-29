<script setup lang="ts">
import { useMachine } from "@understudy-build/fsm/vue"

import { places } from "./places"

const city = useState("city", () => "Lyon")
const view = useMachine(places, { initial: { state: "loading", data: { city: city.value } } })
</script>

<template>
  <main>
    <output>{{
      view.match({
        loading: ({ data }) => `Loading ${data.city}`,
        ready: ({ data }) => `${data.place}: ${data.votes}`,
        failed: () => "Failed",
      })
    }}</output>
    <button type="button" :disabled="view.state !== 'ready'" @click="view.send.vote?.()">
      Vote
    </button>
  </main>
</template>
