import * as f from "@understudy-build/fsm"

type Profile = { name: string }
export type Permissions = readonly ("read" | "write")[]
type Account = { user: string; team: string }
type Loading = Account & { profile?: Profile; permissions?: Permissions; slow: boolean }
type Failure = { reason: "profile" | "permissions" | "timeout" }

const load = f.to("loading", (_, { user, team }: Account) => ({ user, team, slow: false }))
/** The states that end a load. */
export const loaded = ["ready", "failed", "idle"] as const

export const account = f.machine("idle", {
  idle: { load },
  loading: f.on(f.data<Loading>, {
    load,
    cancel: "idle",
    switchTeam: f.stay(({ user, profile, slow, team: current }, { team }: { team: string }) =>
      team === current
        ? f.refuse("current team")
        : { user, team, slow, ...(profile && { profile }) },
    ),
    profile: f.task(f.data<Profile>, {
      input: "user",
      done: [
        f.to("ready", ({ permissions }, profile) =>
          permissions ? { profile, permissions } : f.skip,
        ),
        f.stay(({ user, team, slow }, profile) => ({ user, team, slow, profile })),
      ],
      fail: f.to("failed", () => ({ reason: "profile" })),
    }),
    permissions: f.task(f.data<Permissions>, {
      input: "team",
      done: [
        f.to("ready", ({ profile }, permissions) => (profile ? { profile, permissions } : f.skip)),
        f.stay(({ user, team, slow }, permissions) => ({ user, team, slow, permissions })),
      ],
      fail: f.to("failed", () => ({ reason: "permissions" })),
    }),
    hint: f.after(
      500,
      f.stay((data) => ({ ...data, slow: true })),
    ),
    deadline: f.after(
      2000,
      f.to("failed", () => ({ reason: "timeout" })),
    ),
  }),
  ready: f.on(f.data<{ profile: Profile; permissions: Permissions }>, { load }),
  failed: f.on(f.data<Failure>, { load }),
})

export function loadAccount(tasks: f.TasksOf<typeof account>, options: { clock?: f.Clock } = {}) {
  return f.actor(account, { ...options, tasks })
}
