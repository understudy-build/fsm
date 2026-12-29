import { defineConfig } from "vitest/config"

/**
 * The generated tests with 100 times as many cases. `work.test.ts` holds more than half of the work,
 * so every file runs four times with a quarter of the cases, which keeps all cores busy to the end.
 */
export default defineConfig({
  test: {
    maxWorkers: "100%",
    projects: [1, 2, 3, 4].map((part) => ({
      extends: "./vitest.config.ts",
      test: {
        name: `part ${part}`,
        include: ["tests/properties/*.test.ts"],
        env: { FSM_SCALE: process.env.FSM_SCALE ?? "25" },
      },
    })),
  },
})
