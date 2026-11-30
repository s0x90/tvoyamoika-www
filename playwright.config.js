import { defineConfig, devices } from '@playwright/test'
import { credentials } from './test/fixtures.js'

const port = '8087'
const baseURL = 'http://127.0.0.1:' + port

export default defineConfig({
  testDir: './e2e',
  use: { ...devices['Desktop Chrome'], baseURL },
  webServer: {
    command: 'pnpm start',
    url: baseURL + '/healthz',
    env: {
      HOST: '127.0.0.1',
      PORT: port,
      DB_PATH: ':memory:',
      ADMIN_USER: credentials.username,
      ADMIN_PASSWORD: credentials.password,
      SECURE_COOKIES: 'false',
      TRUSTED_PROXY_ADDRESSES: '',
    },
  },
})
