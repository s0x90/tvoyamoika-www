import assert from 'node:assert/strict'
import test from 'node:test'
import { adminRequest } from '../admin/src/api.js'
import { readPendingCreation, writePendingCreation } from '../admin/src/pending-creation.js'
import { adminRequestHeader, idempotencyHeader } from '../shared/admin-contract.js'

test('sends admin headers, same-origin credentials and JSON only when needed', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (_path, { method }) => (
    method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ id: 5 })
  ))
  assert.deepEqual(await adminRequest('/content/locations'), { id: 5 })
  assert.equal(await adminRequest('/session', { method: 'DELETE' }), null)
  assert.deepEqual(await adminRequest('/content/locations', { method: 'POST', body: { position: 5 }, createKey: 'draft-key' }), { id: 5 })

  const calls = fetch.mock.calls.map(({ arguments: [path, { signal, ...options }] }) => {
    assert.ok(signal instanceof AbortSignal)
    return [path, options]
  })
  const headers = { [adminRequestHeader]: '1' }
  assert.deepEqual(calls, [
    ['/admin/api/content/locations', { method: 'GET', credentials: 'same-origin', headers, body: undefined }],
    ['/admin/api/session', { method: 'DELETE', credentials: 'same-origin', headers, body: undefined }],
    ['/admin/api/content/locations', {
      method: 'POST', credentials: 'same-origin',
      headers: { ...headers, [idempotencyHeader]: 'draft-key', 'Content-Type': 'application/json' },
      body: '{"position":5}',
    }],
  ])
})

test('preserves API error statuses and distinguishes invalid JSON from network failure', async (t) => {
  const responses = new Map([
    ['/admin/api/stale', Response.json({ message: 'Запись уже изменилась.' }, { status: 409 })],
    ['/admin/api/invalid', new Response('<p>Not JSON</p>')],
    ['/admin/api/unknown', Response.json({}, { status: 500 })],
  ])
  t.mock.method(globalThis, 'fetch', async (path) => {
    if (responses.has(path)) return responses.get(path)
    throw new TypeError('fetch failed')
  })
  await assert.rejects(adminRequest('/stale'), { status: 409, message: 'Запись уже изменилась.' })
  await assert.rejects(adminRequest('/invalid'), { status: 200, message: 'Не удалось выполнить запрос.' })
  await assert.rejects(adminRequest('/unknown'), { status: 500, message: 'Не удалось выполнить запрос.' })
  await assert.rejects(adminRequest('/offline'), /Не удалось связаться с сервером/)
})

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

function useSessionStorage(t, storage) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original)
    else delete globalThis.sessionStorage
  })
}

test('restores a saved draft per collection and removes it after reconciliation', (t) => {
  const pending = { key: 'saved-draft', body: { title: 'Черновик', published: false } }
  const locationKey = 'tvoyamoika.admin.pending-create.v1.locations'
  const programKey = 'tvoyamoika.admin.pending-create.v1.programs'
  const data = new Map([[locationKey, JSON.stringify(pending)], [programKey, '{invalid json']])
  useSessionStorage(t, {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  })
  assert.deepEqual(readPendingCreation('locations'), pending)
  assert.equal(readPendingCreation('programs'), null)
  data.set(programKey, JSON.stringify({ key: 10, body: {} }))
  assert.equal(readPendingCreation('programs'), null)

  writePendingCreation('programs', pending)
  assert.deepEqual(JSON.parse(data.get(programKey)), pending)
  writePendingCreation('locations', null)
  assert.equal(readPendingCreation('locations'), null)
  assert.equal(data.has(locationKey), false)
  assert.deepEqual(readPendingCreation('programs'), pending)
})

test('keeps retries usable in the current page when browser storage is blocked', (t) => {
  const blocked = () => { throw new Error('Storage is disabled') }
  useSessionStorage(t, { getItem: blocked, setItem: blocked, removeItem: blocked })
  const collection = 'blocked-storage'
  const pending = { key: 'current-draft', body: {} }
  assert.equal(readPendingCreation(collection), null)
  writePendingCreation(collection, pending)
  assert.deepEqual(readPendingCreation(collection), pending)
  writePendingCreation(collection, null)
  assert.equal(readPendingCreation(collection), null)
})
