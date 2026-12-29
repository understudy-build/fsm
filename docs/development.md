# Development and checks

Use Node 24.11 or later and pnpm 12. Run `pnpm install --frozen-lockfile` from the repository root. For application code, start with the [examples](examples.md) included in the package.

## Commands

| Command                 | What it does                                                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm run check`        | Checks formatting, lint, dead code and types, then runs tests, `test:package` and `bench:size`.                                                                         |
| `pnpm run fallow`       | Reports unused files, exports and dependencies, import cycles, and imports that cross the [module boundaries](#work-on-the-inspector).                                  |
| `pnpm run test:package` | Checks the installed package, its CLI, guides, examples, declaration emit and [type instantiation budget](design.md#type-checking-cost) on TypeScript 5.9, 6.0 and 7.1. |
| `pnpm run bench:size`   | Measures [bundle sizes](design.md#bundle-costs) against their budgets, checks tree-shaking in esbuild and Vite, and runs the minified consumer bundles.                 |
| `pnpm exec changeset`   | Records a changeset. Add one to any pull request that changes what the package publishes.                                                                               |

The [inference tests](https://github.com/understudy-build/fsm/blob/da5ba4b749bb03bbdb01776d29aeac042726b8e4/tests/inference-contracts.ts) check the same calls against the machine definitions and the declarations they emit. When changing inference, cover the exact type a caller gets and a call TypeScript must reject. Keep inferred types in comments near the relevant expression in the guides.

The package check verifies local links and headings, typechecks every `ts` and `tsx` block and the scripts in Vue and Svelte components, and runs each `ts` block. It compares what each `console.log` prints with the comment beside it, the comment lines below it, or the `text` block after the snippet. It ignores durations, paths and quote style. A comment can explain a value after a comma or in parentheses, as in `// true, a draft accepts submit`.

### Compare dispatch throughput

Build both revisions with the same compiler, then run `node benchmarks/dispatch.mjs /path/to/reference/dist` from the current checkout on an idle machine, and not alongside `pnpm run check`. The reference must have the current API, because both builds run the same consumer. The script reports the median of 15 samples after four warmups and fails if throughput falls by more than 5%.

### Work on the inspector

`src/visual/` is the panel, which runs in the page. `src/visual/source/` is `fsm-visual`, which runs in Node and is the only code that reads or writes TypeScript. The library imports neither at runtime, and the two share only types. `.fallowrc.jsonc` states these boundaries. The panel and `explain` both read `src/facts.ts`. A simulation in the panel is `reproduce` on the recording of the actor, cut at the step on screen.

`pnpm test` runs the tests of both twice: from `src`, then from `dist`, where the build has bundled the panel and shortened private names. To run them on the last build alone, use `pnpm exec vitest run --mode dist tests/visual.test.ts tests/visual-source.test.ts`.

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

The build shortens the private property names listed in [`scripts/build.mjs`](https://github.com/understudy-build/fsm/blob/da5ba4b749bb03bbdb01776d29aeac042726b8e4/scripts/build.mjs). Never add a public property to that list. The bundle checks run esbuild and Vite output with user-defined names that collide with the shortened ones.
