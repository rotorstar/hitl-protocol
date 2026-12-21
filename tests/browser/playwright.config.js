import { defineConfig, devices } from '@playwright/test'

const agentKey = 'browser-test-key'
const demo = 'http://localhost:3457'

export default defineConfig({
  testDir: '.',
  outputDir: '../../test-results/browser',
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL: demo, trace: 'retain-on-failure' },
  metadata: { agentKey },
  webServer: { command: 'node ../../implementations/reference-service/hono/server.js', url: `${demo}/.well-known/hitl.json`, env: { HITL_AGENT_KEY: agentKey } },
  projects: [
    { name: 'desktop-light', use: { ...devices['Desktop Chrome'], colorScheme: 'light' } },
    { name: 'phone-dark', use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 740 }, colorScheme: 'dark' } },
  ],
})
