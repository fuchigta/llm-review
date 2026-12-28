// @ts-check
// mizchi/mutator の試行用設定。CI とゲートには入れていない（ミューテーションのゲートは StrykerJS）。
import { defineConfig } from "@mizchi/mutator";

export default defineConfig({
  // StrykerJS（stryker.config.mjs の mutate）と同じ範囲にして比べられるようにする。
  include: ["src/config.ts", "src/core.ts"],
  runner: "vitest",
  vitestConfig: "vitest.config.mts",
  // json は .mutator/report/mutation.json に出る（mutation-testing-elements 形式）。
  reporters: ["text", "json"],
});
