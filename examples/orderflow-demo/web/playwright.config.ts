import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  use: {
    baseURL: 'http://127.0.0.1:14173',
    trace: 'on-first-retry'
  },
  webServer: [
    {
      command: 'go run ./cmd/server',
      cwd: '../backend-go',
      url: 'http://127.0.0.1:18086/api/health',
      env: { ...process.env, PORT: '18086' },
      reuseExistingServer: false
    },
    {
      command: 'pnpm dev',
      url: 'http://127.0.0.1:14173',
      env: { ...process.env, VITE_API_BASE_URL: 'http://127.0.0.1:18086' },
      reuseExistingServer: false
    }
  ]
});
