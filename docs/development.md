# Development and checks

Use Node 24.11 or later and pnpm 12. Run `pnpm install --frozen-lockfile` from the repository root. For application code, start with the [examples](examples.md) included in the package.

## Commands

| Command                 | What it does                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm run check`        | Checks formatting, lint, dead code and types, then runs tests, `test:model`, `test:package`, `bench:size` and `bench:types`.                                                                                       |
| `pnpm run fallow`       | Reports unused files, exports and dependencies, import cycles, and imports that cross the [module boundaries](#work-on-the-inspector).                                                                             |
| `pnpm test`             | Runs every test from `src` (`test:unit`), then from `dist` (`test:dist`), then the React tests with compiled components (`test:compiler`). CI shards `test:unit` and `test:dist` across parallel jobs.             |
| `pnpm run test:model`   | Checks the rules of the [scheduler model](#choose-where-a-test-goes) in every situation that it can reach, with [TLA-ts](https://tla-ts.com).                                                                      |
| `pnpm run test:package` | Checks the installed package, its CLI, guides, examples and declaration emit across the configured TypeScript versions.                                                                                            |
| `pnpm run test:apps`    | Installs the packed library in an app on Next.js, TanStack Start (React and Solid), Nuxt and SvelteKit, then builds and uses each one in Chromium. Name an app, such as `next`, to run only that one.              |
| `pnpm run test:peers`   | Runs the tests on the oldest React, Vue, Solid and Svelte that `peerDependencies` accepts, then the React tests on React 19.0, in a temporary copy.                                                                |
| `pnpm run test:mutate`  | Breaks the runtime in one place at a time and reports the changes that [no test notices](#find-what-the-tests-miss). Takes half an hour. Add `--mutate src/work.ts` to check one module.                           |
| `pnpm run test:browser` | Runs the framework tests in Chromium, Firefox and WebKit, and the leak tests in Chromium. Run `pnpm exec playwright install --only-shell chromium firefox webkit` once first. Add `--project firefox` to pick one. |
| `pnpm run bench:size`   | Measures [bundle sizes](design.md#bundle-costs) against their budgets, checks tree-shaking in esbuild and Vite, and runs the minified consumer bundles.                                                            |
| `pnpm run bench:types`  | Counts [type instantiations](design.md#type-checking-cost) against their budgets on each compiler.                                                                                                                 |
| `pnpm exec changeset`   | Records a changeset. Add one to any pull request that changes what the package publishes.                                                                                                                          |

`bench:size` and `bench:types` also fail when the tables in [Design](design.md) are out of date. Add `--write` to update them.

The [inference tests](https://github.com/understudy-build/fsm/blob/main/tests/inference-contracts.ts) check the same calls against the machine definitions and the declarations they emit. When changing inference, cover the exact type a caller gets and a call TypeScript must reject. Keep inferred types in comments near the relevant expression in the guides.

The package check verifies local links and headings, typechecks every `ts` and `tsx` block and the scripts in Vue and Svelte components, and runs each `ts` block. It compares what each `console.log` prints with the comment beside it, the comment lines below it, or the `text` block after the snippet. It ignores durations, paths and quote style. A comment can explain a value after a comma or in parentheses, as in `// true, a draft accepts submit`.

### Choose where a test goes

- `tests/network/` answers requests with [MSW](https://mswjs.io), below `fetch`. `endpoint` holds each request until the test replies, so a test decides the order of replies, failures and aborts. A request without a handler fails the test. `checkCatalog` runs the same screen and user on every framework: add a behavior there when all adapters should share it.
- `tests/properties/` generates machines, events and reply orders with [fast-check](https://fast-check.dev), and compares the library with a small interpreter that shares none of its code. `machines.ts` covers transitions, and `work.ts` adds tasks, timers, children, groups, parallel regions and pauses. In half of the runs, `swarm.ts` leaves out some kinds of command, such as every reply or every pause, so that the others repeat until something builds up. A rule that you change in the guides changes in the interpreter too.
- `tests/properties/resume.test.ts` needs no interpreter. Two actors take the same steps, and one of them is saved and restored along the way, or takes a step as a pure `position`. Their states, saves, task calls and run IDs must stay the same. `resume.ts` generates the machines, with every timer, groups, children, nested regions, and `when` rules that only a new release turns on. Add new work that a save can hold there.
- `tests/faults.test.ts` makes each call from a machine to the application throw in turn: services, cleanups, subscribers, schemas, clocks and storage. `tests/properties/faults.test.ts` does the same to the mappers, guards and keys of generated machines.
- `tests/model/` describes how an actor orders its work, as pure functions from one situation to the next. `pnpm run test:model` checks the rules of each `*.tla.ts` file across the full reachable state space, and the `*.test.ts` file beside it takes each step on a real actor. When you change how the scheduler orders work, change the model first. No model covers `when` guards, keyed children, `join`, groups, regions, `watch`, `batch`, `resource`, tasks that finish after a pause, saves, or two of these features at once, such as a timer inside a child or a service of a child that sends while it starts. `tests/properties/work.ts` samples guards, keyed children, groups, regions, `finish` tasks, saves and timers inside children. Each model adds one feature, because a single model of all of them would have too many situations to check:
  - `scheduler.ts` runs one task: sends, old views, late replies, sends from a subscriber, pauses and stops. The actor takes its steps with two unanswered calls at most, and the rules allow three.
  - `starting.ts` runs two tasks whose services send, throw, pause or stop before they return.
  - `timers.ts` runs `after`, `debounce` and `deadline` beside a task, on a virtual clock.
  - `children.ts` runs two children with a task each: a child that finishes, replies that cross a commit of the parent, and a subscriber of a child that sends to the parent.
- `tests/react-19.test.tsx` covers form actions, optimistic state, transitions, `use` and effect events. It skips itself on React 18.
- `tests/browser/leaks.tsx` opens, uses and closes 1,000 screens per framework, collects garbage and counts what survived. Only Chromium lets a test do that. Track new objects with `see` in `room.ts`, and avoid `expect.poll`, which keeps what it closes over until the test ends.
- `tests/apps/` holds one small app per framework, and `places.ts` is the machine that they share. `check.mjs` reads the markup of the server, watches hydration keep it, and edits the screen and the machine while the development server runs. No task may run on the server, and no work may stay behind after an edit. These checks run every night, before a release, and on pull requests that change an adapter. The apps have no lockfile, so they also find releases that break us.
- `pnpm run test:compiler` runs the React tests again with their components compiled by React Compiler.

The service worker that intercepts requests in a browser does not report aborts, so `test:browser` skips those assertions. The same tests check them in Node.

### Replay a generated failure

A failed property prints a seed and the shortest case it found. Pass that `seed` and `path` to `fc.assert` to replay it, then add the case as an ordinary test before you fix the bug.

Each property runs for a second or two on a pull request. `pnpm exec vitest run --config vitest.nightly.config.ts` tries 100 times as many cases, in four parts that keep four cores busy. The nightly workflow shards that across parallel CI runners, for 800 times as many. Every part has its own seeds. To save time, both leave out stack traces: replay the failure with plain `vitest run` to see them. Set `FSM_SCALE` to change how many cases a run tries.

### Find what the tests miss

`pnpm run test:mutate --mutate src/storage.ts` copies the repository and changes the module in one place at a time: it removes a statement, flips a condition or empties a string. [Stryker](https://stryker-mutator.io) then runs the tests that reach the change, from the fastest file on, and stops at the first failure. `src/` itself never changes. Without `--mutate`, it checks the 14 modules of the runtime that `stryker.config.mjs` lists. The unchanged code runs first and takes a minute.

The log prints each change that survived, then a table. `artifacts/mutation/report.html` shows the same changes inside the source.

| Result     | Meaning                                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| `killed`   | A test failed. `Test timed out` as the reason means that it waited for something that the change prevents. |
| `timeout`  | The run never ended, usually in a loop. The tests noticed that too.                                        |
| `survived` | Every test that reaches the change passed.                                                                 |
| `no cov`   | No test reaches the code. Most are the texts of errors.                                                    |
| `errors`   | The change does not compile, so it says nothing about the tests. The score leaves it out.                  |

A survivor is a question, not a bug. Read the code, then place it:

- No difference: another check gives the same result, or the change only repeats work or keeps memory for longer. Leave it. Every `NODE_ENV` check leaves a few of these.
- A difference that a user can see: write a test for that behavior through the public API, and run the module again to see it fail there.
- A difference that nobody needs: the code can go.

Do not aim for a score. Properties run with one fixed seed here (`tests/seed.ts`), so two runs try the same cases. The tests of the inspector (`tests/visual*.test.ts`) do not run, since they cover `src/visual/` and take as long as all the others together. The Mutation workflow checks every module each Sunday, and shares the changes among 16 jobs. A survivor never fails one, so read their logs. Each job counts the changes of the others under `errors`.

After you add tests, `--incremental` keeps the results that they cannot change. Leave it out after a change in `src/`, where a kept result can be wrong.

### Compare speed

Build a checkout of the revision to compare with, then run `node benchmarks/dispatch.mjs /path/to/that/checkout` from the current one, on an idle machine and not alongside `pnpm run check`. Both builds run the same consumers in turn, so the reference must have the current API. Each line shows the median change of 15 rounds and the range that holds 80% of them. The script fails if an operation is more than 5% slower across that range.

`pnpm run bench:growth` times the same operations with 16, 128 and 800 actors, children, regions or states. It fails when the time grows faster than the operation allows. `pnpm run bench:editor` times completions after `send.` in machines with 10, 50 and 300 states, on each TypeScript version. Both run every night.

### Weigh an actor

After a build, `node benchmarks/memory.mjs` prints the bytes that a machine, an actor, a running task or a child keeps on the heap in production. It holds 2,000 of each in a new Node process and divides. Pass another built checkout to weigh that one. Nothing fails on the result: read it in the report below.

Two things in the code of a session weigh the most:

- A function that closes over the session takes about 70 bytes in every actor. Put one that reads none of its variables outside, or on the shared prototype of `Inbox`.
- An object literal with a getter gets a new function each time, so V8 stores its properties in a hash table of 450 to 850 bytes. Define the getter from one shared descriptor, as `expose` does for `view`. `Object.create(null)` makes a hash table too, and `Object.create(bare)` does not.

### Read the report on a pull request

CI comments on each pull request with the bundle sizes, type instantiations, memory and speed of the base branch and of the change. The last section runs the fsm solutions of eight [hard problems](https://github.com/understudy-build/fsm/tree/main/benchmarks/problems) on both. It says whether each one still compiles and follows its rules, and how many deliberate mistakes the compiler catches. The report never blocks a merge. The size and type budgets do, in the checks above. For a pull request from a fork, read the summary of the `report` job.

To print the same report locally, build a checkout of `main`, then run `pnpm run bench:size && node benchmarks/report.mjs /path/to/that/checkout main`.

### Merge and release

A pull request can merge once the `passed` check of CI succeeds. It needs every job in [`checks.yml`](https://github.com/understudy-build/fsm/blob/main/.github/workflows/checks.yml): those of `pnpm run check`, the three browsers and the oldest frameworks. A push to `main` runs the same jobs in the Release workflow, which publishes to npm only if they, `test:apps` and the nightly workflow pass on that commit.

Release opens the "Version Packages" pull request and starts CI on its branch, which reports `passed` as a commit status. Ignore the banner that asks to approve workflows: those runs are duplicates. If `passed` never arrives, start CI again with `gh workflow run ci.yml --ref changeset-release/main`.

### Work on the inspector

`src/visual/` is the panel, which runs in the page. `src/visual/source/` is `fsm-visual`, which runs in Node and is the only code that reads or writes TypeScript. The library imports neither at runtime, and the two share only types. `.fallowrc.jsonc` states these boundaries. The panel and `explain` both read `src/facts.ts`. A simulation in the panel is `reproduce` on the recording of the actor, cut at the step on screen.

In `dist` the build has bundled the panel and shortened private names. `pnpm run test:dist` runs the tests on it.

## Add a guide example

Use public package imports in the example and the guide. The TypeScript project resolves them to `src/` during development. The package check copies the shipped examples into an application and reads Markdown recursively from the installed package. A snippet that imports a local module needs a link to the file beside it.

## Production bundles

Set `process.env.NODE_ENV` to `"production"` when bundling. A browser import without a `process` global also runs in production mode. Production skips the checks for declaration mistakes that TypeScript already reports, such as a malformed table, a duplicate activity or an extra service. It keeps schema parsing, service lookup and the feedback limit. Four errors carry a code instead of a message:

| Production error | Meaning                            |
| ---------------- | ---------------------------------- |
| FSM2             | The target state does not exist.   |
| FSM3             | No branch matched the event.       |
| FSM4             | The source state does not exist.   |
| FSM5             | The state cannot handle the event. |

The build shortens the private property names listed in [`scripts/build.mjs`](https://github.com/understudy-build/fsm/blob/main/scripts/build.mjs). Never add a public property to that list. The bundle checks run esbuild and Vite output with user-defined names that collide with the shortened ones.
