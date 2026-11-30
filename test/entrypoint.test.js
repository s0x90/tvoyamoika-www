import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { adminRequestHeader } from '../shared/admin-contract.js'
import { credentials } from './fixtures.js'

test('starts the server with its environment and shuts it down cleanly', { timeout: 10_000 }, async (t) => {
  const entrypoint = new URL('../server/index.js', import.meta.url).href
  // Closing stdin triggers the production shutdown handler on Windows too.
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
    await import(${JSON.stringify(entrypoint)})
    process.stdin.once('end', () => process.emit('SIGTERM'))
    process.stdin.resume()
  `], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: '0',
      DB_PATH: ':memory:',
      ADMIN_USER: credentials.username,
      ADMIN_PASSWORD: credentials.password,
      SECURE_COOKIES: 'true',
      TRUSTED_PROXY_ADDRESSES: '',
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const exited = once(child, 'close')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  })

  const output = createInterface({ input: child.stdout })
  const { value: message } = await output[Symbol.asyncIterator]().next()
  assert.match(message ?? '', /listening on http:\/\/127\.0\.0\.1:[1-9]\d*$/)
  const baseURL = message.split(' ').at(-1)
  const response = await fetch(baseURL + '/admin/api/session', {
    method: 'POST',
    headers: { [adminRequestHeader]: '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
    signal: t.signal,
  })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { user: credentials.username })
  assert.match(response.headers.get('set-cookie'), /; Secure(?:;|$)/)

  child.stdin.end()
  assert.deepEqual(await exited, [0, null])
})
