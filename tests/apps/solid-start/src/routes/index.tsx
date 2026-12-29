import { createFileRoute } from "@tanstack/solid-router"

import { Screen } from "../screen"

export const Route = createFileRoute("/")({
  loader: () => ({ city: "Lyon" }),
  component: Page,
})

function Page() {
  const data = Route.useLoaderData()
  return <Screen city={data().city} />
}
