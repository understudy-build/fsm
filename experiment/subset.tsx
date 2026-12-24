import * as f from "@understudy-build/fsm"
import { useMachine } from "@understudy-build/fsm/react"
import { useState } from "react"

type Account = { user: string; team: string }
type Profile = { name: string }
type Permissions = readonly ("read" | "write")[]
const load = f.to("loading", (_, { user, team }: Account) =>
  user ? { user, team } : f.refuse("missing user"),
)
export const directory = f.machine("idle", {
  idle: { load },
  loading: f.on(f.data<Account>, {
    load,
    cancel: "idle",
    profile: f.task(f.data<Profile>, {
      input: "user",
      done: f.stay(({ user, team }) => ({ user, team })),
      fail: "failed",
    }),
    permissions: f.task(f.data<Permissions>, {
      input: "team",
      done: f.stay(({ user, team }) => ({ user, team })),
      fail: "failed",
    }),
    audit: f.task({
      input: "user",
      done: f.stay(({ user, team }) => ({ user, team })),
      fail: "failed",
    }),
  }),
  failed: { load },
})

export function Directory({ tasks }: { tasks: f.TasksOf<typeof directory> }) {
  const { send } = useMachine(directory, { tasks })
  const [name, setName] = useState("Unknown")
  const [permissions, setPermissions] = useState("Pending")
  async function loadUser({ user, team }: Account) {
    const { profile, permissions } = send.load({ user, team }).tasks
    await Promise.all([
      profile.then((result) => {
        if (result.status === "done") setName(result.value.name)
      }),
      permissions.then((result) => {
        if (result.status === "done") setPermissions(result.value.join(", "))
      }),
    ])
  }
  return (
    <section>
      <button onClick={() => void loadUser({ user: "Eli", team: "A" })}>Load account</button>
      <output aria-label="Profile">{name}</output>
      <output aria-label="Permissions">{permissions}</output>
    </section>
  )
}
