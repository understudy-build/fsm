import { Screen } from "./screen"

// Render on each request, as a page with the data of one user does.
export const dynamic = "force-dynamic"

export default function Page() {
  return <Screen city="Lyon" />
}
