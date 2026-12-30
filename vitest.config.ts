import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
  test: {
    setupFiles: ["./test/setup.ts"],
    poolOptions: {
      workers: {
        // One runtime for all files: one per file starves CI's CPUs and tests time out (CCP-1608).
        singleWorker: true,
        wrangler: { configPath: "./wrangler.toml" },
        miniflare: {
          bindings: {
            EXPORT_BEARER_TOKEN: "test-export-token",
            SLI_BEARER_TOKEN: "test-sli-token",
          },
        },
      },
    },
  },
});
