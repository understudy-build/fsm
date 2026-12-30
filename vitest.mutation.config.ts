import { configDefaults, defineConfig, mergeConfig } from "vitest/config"
import { BaseSequencer, type TestSpecification } from "vitest/node"

import base from "./vitest.config.ts"

/** Vitest starts with the slowest files. Most mutants fail in a fast one, which ends their run. */
class Fastest extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const time = (file: TestSpecification) =>
      this.ctx.cache.getTestSpecificationResult(file)?.duration ?? 0
    return files.toSorted((a, b) => time(a) - time(b))
  }
}

/** The unit tests, as Stryker runs them against each mutant. */
export default defineConfig((env) =>
  mergeConfig(base(env), {
    test: {
      setupFiles: ["tests/seed.ts"],
      sequence: { sequencer: Fastest },
      // They test src/visual, and take as long as all the others together.
      exclude: [...configDefaults.exclude, "tests/visual*.test.ts"],
    },
  }),
)
