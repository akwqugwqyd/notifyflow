import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './apps/api/tests/browser',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:5174',
    browserName: 'chromium',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  outputDir: '.cache/playwright-results',
  reporter: 'list',
  webServer: [
    {
      command: 'node --import tsx apps/api/tests/browser-server.ts',
      url: 'http://127.0.0.1:3100/health',
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'npm run dev --workspace=@notifyflow/web -- --port 5174',
      url: 'http://127.0.0.1:5174',
      reuseExistingServer: false,
      timeout: 30_000,
      env: { API_PROXY_TARGET: 'http://127.0.0.1:3100' },
    },
  ],
});
