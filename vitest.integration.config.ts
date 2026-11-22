import { defineConfig } from "vitest/config";

/**
 * ローカル通しテスト（npm run test:integration）。
 * ローカルの Supabase（npm run db:start:api）が必要。データベースを共有するため、ファイルは1つずつ順に実行する。
 *
 * 環境変数とモックは各テストファイルの後始末で明示的に元に戻す
 * （unstubEnvs / restoreMocks を使うと beforeAll で用意したものがテストの前に外れるため使わない）。
 * 外部への通信は setup.ts の安全装置で常に止めている。
 */
export default defineConfig({
  test: {
    include: ["tests/integration/**/*.test.ts"],
    setupFiles: ["tests/integration/setup.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
