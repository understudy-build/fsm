import { createFileRoute } from "@tanstack/react-router"

import { Screen } from "../screen"

export const Route = createFileRoute("/")({
  loader: () => ({ city: "Lyon" }),
  component: Page,
})

function Page() {
  const { city } = Route.useLoaderData()
  return <Screen city={city} />
}
