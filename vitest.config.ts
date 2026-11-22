import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    // ローカル通しテストはデータベースが必要なため、npm run test:integration で別に実行する
    exclude: ["tests/integration/**", "node_modules/**"],
    environment: "node",
    // テストで実際の環境変数や外部サービスを使わない
    unstubEnvs: true,
  },
});
