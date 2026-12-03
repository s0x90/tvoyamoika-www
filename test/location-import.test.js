import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Script } from 'node:vm'
import { adminRequestHeader, idempotencyHeader } from '../shared/admin-contract.js'
import { credentials, location, startTestApp } from './fixtures.js'

const endpoint = '/admin/api/content/locations'
const importerFile = new URL('../scripts/import-wash-locations.js', import.meta.url)
const importer = new Script(await readFile(importerFile, 'utf8'), { filename: importerFile.pathname })

async function openImport(t) {
  const { baseURL, stop } = await startTestApp()
  t.after(stop)
  const login = await fetch(baseURL + '/admin/api/session', {
    method: 'POST',
    headers: { [adminRequestHeader]: '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
  })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie').split(';', 1)[0]
  await login.json()

  function request(path, options = {}) {
    return fetch(baseURL + path, { ...options, headers: { ...options.headers, Cookie: cookie } })
  }

  return {
    run({ fetch = request, messages = [] } = {}) {
      return importer.runInNewContext({
        window: { location: { pathname: '/admin/' } },
        console: { info: (message) => messages.push(message), warn: (message) => messages.push(message) },
        fetch,
        AbortController,
        setTimeout,
        clearTimeout,
      })
    },
    request,
    async rows() {
      const response = await request(endpoint, { headers: { [adminRequestHeader]: '1' } })
      assert.equal(response.status, 200)
      return response.json()
    },
    async save(body, id) {
      const response = await request(id ? `${endpoint}/${id}` : endpoint, {
        method: id ? 'PUT' : 'POST',
        headers: {
          [adminRequestHeader]: '1',
          'Content-Type': 'application/json',
          [idempotencyHeader]: randomUUID(),
        },
        body: JSON.stringify(body),
      })
      assert.equal(response.status, id ? 200 : 201)
      return response.json()
    },
  }
}

test('import preserves legacy and edited rows and recovers when a save response is lost', async (t) => {
  const admin = await openImport(t)
  await admin.save({ ...location, city: 'МАРМЫЛЕВО', address: 'Автодорога  80Н-490', published: true })
  await admin.save({ ...location, coordinates: '54.8002380 , 55.8715430' })

  await assert.rejects(admin.run({
    async fetch(path, options) {
      const response = await admin.request(path, options)
      if (options.method !== 'POST') return response
      assert.equal(response.status, 201)
      await response.json()
      return new Response('<h1>Gateway response</h1>', { status: 200 })
    },
  }), /Булгаково: .*Неожиданный ответ сервера/)

  const partial = await admin.rows()
  assert.equal(partial.length, 3)
  const added = partial.find(({ city }) => city === 'Булгаково')
  assert.equal(added.published, false)
  const edited = await admin.save({ ...added, address: 'Другой ориентир', city: 'Уфа', coordinates: '', published: true }, added.id)

  const messages = []
  await admin.run({ messages })
  await admin.run()
  const rows = await admin.rows()
  assert.equal(rows.length, 4)
  assert.equal(rows.find(({ id }) => id === edited.id).revision, edited.revision)
  assert.equal(rows.find(({ id }) => id === edited.id).published, true)
  assert.deepEqual(rows.filter(({ published }) => !published).map(({ city }) => city), ['Екатеринбург', 'Зубово'])
  assert.ok(messages.some((message) => message.startsWith('Мармылево: проверьте координаты')))
  assert.ok(messages.some((message) => message.startsWith('Булгаково: проверьте координаты')))
})

test('import stops if the server accepts a draft without saving the pin', async (t) => {
  const admin = await openImport(t)
  await assert.rejects(admin.run({
    fetch(path, options) {
      if (options.method !== 'POST') return admin.request(path, options)
      const { coordinates, ...legacyBody } = JSON.parse(options.body)
      return admin.request(path, { ...options, body: JSON.stringify(legacyBody) })
    },
  }), /Мармылево: черновик №\d+ создан, но сервер не сохранил координаты/)
  const rows = await admin.rows()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].coordinates, undefined)
})

test('import prefers its stable key to a matching pin and a matching pin to an address', async (t) => {
  const admin = await openImport(t)
  await admin.run()
  const imported = await admin.rows()
  const stable = imported.find(({ city }) => city === 'Мармылево')
  const pin = imported.find(({ city }) => city === 'Михайловка')
  await admin.save({ ...stable, coordinates: '54, 55' }, stable.id)
  await admin.save({ ...location, position: 0, coordinates: stable.coordinates })
  const matchingAddress = await admin.save({ ...location, city: pin.city, address: pin.address, position: 0 })

  const messages = []
  await admin.run({
    messages,
    async fetch(path, options) {
      assert.equal(options.method, undefined)
      const response = await admin.request(path, options)
      const rows = await response.json()
      // Simulate older API data with a malformed optional field and a matching
      // pin under a different key, so the exact-pin fallback is exercised.
      rows.find(({ id }) => id === matchingAddress.id).coordinates = 123
      rows.find(({ id }) => id === pin.id).createKey = null
      return Response.json(rows)
    },
  })

  assert.ok(messages.some((message) => message.startsWith('Мармылево: проверьте координаты') && message.includes(`№${stable.id}`)))
  assert.ok(messages.includes('Михайловка: запись уже есть.'))
  assert.equal((await admin.rows()).length, 6)
})

test('simultaneous imports use the same keys even after reading the same empty catalog', async (t) => {
  const admin = await openImport(t)
  const { promise: bothRead, resolve: releaseReads } = Promise.withResolvers()
  let readCount = 0
  const messages = []
  async function fetch(path, options) {
    const response = await admin.request(path, options)
    if (options.method === 'POST') return response
    const rows = await response.json()
    assert.equal(rows.length, 0)
    if (++readCount === 2) releaseReads()
    await bothRead
    return Response.json(rows)
  }

  await Promise.all([admin.run({ fetch, messages }), admin.run({ fetch, messages })])
  assert.equal((await admin.rows()).length, 4)
  assert.equal(messages.filter((message) => message.endsWith('черновик добавлен.')).length, 4)
  assert.equal(messages.filter((message) => message.endsWith('запись уже есть.')).length, 4)
})
