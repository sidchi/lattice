import { defineConfig, devices } from "@playwright/test";

import baseConfig from "./playwright.config";

/**
 * The README screenshot tour: `npm run build && npm run screenshots`.
 *
 * Same production server and freshly prepared database as the E2E suite (the `webServer`
 * block is shared), but it runs `e2e/screenshots/*.screenshots.ts`, which the E2E config's
 * default `*.spec.ts` pattern never picks up. Images are written to docs/screenshots/.
 */
export default defineConfig({
  ...baseConfig,
  testMatch: "**/screenshots/*.screenshots.ts",
  outputDir: "./e2e/.results/screenshots",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  // The tour records five practice sessions end to end, so give it room.
  timeout: 120_000,
  use: {
    ...baseConfig.use,
    ...devices["Desktop Chrome"],
    viewport: { width: 1280, height: 800 },
    // Retina-sharp images for the README without full-page captures bloating the repository.
    deviceScaleFactor: 2,
    colorScheme: "light",
    trace: "off",
    screenshot: "off",
  },
  projects: [{ name: "screenshots" }],
});
