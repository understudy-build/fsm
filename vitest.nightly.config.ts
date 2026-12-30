import { defineConfig } from "vitest/config"
import { BaseSequencer, type TestSpecification } from "vitest/node"

/**
 * Vitest would finish one part before the next, and leave cores idle while the last part runs its
 * longest file. The four copies of a file take equally long, so they start together.
 */
class ByFile extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    return files.toSorted((a, b) => a.moduleId.localeCompare(b.moduleId))
  }
}

/** The generated tests with 100 times as many cases: every file runs four times with a quarter. */
export default defineConfig({
  test: {
    maxWorkers: "100%",
    sequence: { sequencer: ByFile },
    projects: [1, 2, 3, 4].map((part) => ({
      extends: "./vitest.config.ts",
      test: {
        name: `part ${part}`,
        include: ["tests/properties/*.test.ts"],
        setupFiles: ["tests/properties/traceless.ts"],
        env: { FSM_SCALE: process.env.FSM_SCALE ?? "25" },
      },
    })),
  },
})
