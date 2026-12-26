import * as f from "@understudy-build/fsm"

type Profile = { name: string }
export type Permissions = readonly ("read" | "write")[]
type Account = { user: string; team: string }
type Loading = Account & { profile?: Profile; permissions?: Permissions; slow: boolean }

const load = f.to("loading", (_, { user, team }: Account) => ({ user, team, slow: false }))

export const account = f.machine("idle", {
  idle: { load },
  // Declare partial results here so either completion handler can read the other result.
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
        f.stay((data, profile) => ({ ...data, profile })),
      ],
      fail: f.to("failed", () => ({ reason: "profile" })),
    }),
    permissions: f.task(f.data<Permissions>, {
      input: "team",
      done: [
        f.to("ready", ({ profile }, permissions) => (profile ? { profile, permissions } : f.skip)),
        f.stay((data, permissions) => ({ ...data, permissions })),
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
  // TypeScript infers both fields as required. The f.skip branches never enter ready.
  ready: { load },
  // TypeScript infers "profile" | "permissions" | "timeout" for reason across all three routes.
  failed: { load },
})

export function loadAccount(tasks: f.TasksOf<typeof account>, options: { clock?: f.Clock } = {}) {
  return f.actor(account, { ...options, tasks })
}
