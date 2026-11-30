import assert from 'node:assert/strict'
import test from 'node:test'
import { adminRequest } from '../admin/src/api.js'

test('admin deadline covers a stalled response body and preserves the create key', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(globalThis, 'fetch', async (_url, { signal, headers }) => {
    assert.equal(headers['Idempotency-Key'], 'draft-key')
    return {
      status: 201,
      ok: true,
      json: () => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
    }
  })
  const result = assert.rejects(
    adminRequest('/content/locations', { method: 'POST', body: {}, createKey: 'draft-key' }),
    /не ответил вовремя/,
  )
  await Promise.resolve()
  t.mock.timers.tick(15_000)
  await result
})
