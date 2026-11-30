import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { adminRequestHeader, idempotencyHeader } from '../shared/admin-contract.js'
import { makeApp } from '../server/app.js'

const username = 'test-admin'
const password = 'password used only by local tests'
const credentials = { username, password }
const location = {
  title: 'Проверка публикации',
  city: 'Екатеринбург',
  address: 'Тестовая улица, 17',
  hours: '08:00–20:00',
  position: 10,
  published: false,
}

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'tvoyamoika-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

async function start(t, options = {}) {
  const { app, close } = makeApp({ dbPath: ':memory:', user: username, password, ...options })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    close()
  })
  const base = 'http://127.0.0.1:' + server.address().port
  function request(path, options) {
    return fetch(base + path, options)
  }
  function admin(path, { method = 'GET', body, cookie, key, headers } = {}) {
    return request('/admin/api' + path, {
      method,
      headers: {
        [adminRequestHeader]: '1',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(key ? { [idempotencyHeader]: key } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }
  async function login() {
    const response = await admin('/session', { method: 'POST', body: credentials })
    assert.equal(response.status, 200)
    return response.headers.get('set-cookie').split(';', 1)[0]
  }
  return { request, admin, login }
}

test('retrying an interrupted create returns one row and cannot overwrite its content', async (t) => {
  const { admin, login, request } = await start(t)
  const cookie = await login()
  const key = randomUUID()
  const create = (body) => admin('/content/locations', { method: 'POST', body, cookie, key })
  const results = await Promise.all([create(location), create(location)])
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 201])
  const [entry, replay] = await Promise.all(results.map((response) => response.json()))
  assert.deepEqual(replay, entry)
  assert.equal((await create({ ...location, published: true })).status, 409)

  const edit = { ...entry, published: true }
  assert.equal((await admin('/content/locations/' + entry.id, { method: 'PUT', body: edit, cookie })).status, 200)
  assert.equal((await admin('/content/locations/' + entry.id, { method: 'PUT', body: edit, cookie })).status, 409)
  const afterEdit = await (await create(location)).json()
  assert.equal(afterEdit.published, true)
  assert.equal(afterEdit.revision, 2)
  const rows = await (await admin('/content/locations', { cookie })).json()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].createKey, key)
  const html = await (await request('/')).text()
  assert.match(html, /Проверка публикации/)
  assert.ok(!html.includes(key))
})

test('migrates the original database and keeps public rendering available for legacy malformed text', async (t) => {
  const dbPath = join(await temporaryDirectory(t), 'v1.sqlite')
  const initialDb = new DatabaseSync(dbPath)
  initialDb.exec(`
    CREATE TABLE entries (
      id INTEGER PRIMARY KEY,
      collection TEXT NOT NULL,
      content TEXT NOT NULL,
      published INTEGER NOT NULL,
      position INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    PRAGMA user_version = 1;
  `)
  const original = { ...location, address: 'ул. Старая ' + String.fromCharCode(0xd800) }
  initialDb.prepare('INSERT INTO entries (collection, content, published, position) VALUES (?, ?, 1, 10)')
    .run('locations', JSON.stringify(original))
  initialDb.close()

  const { admin, login, request } = await start(t, { dbPath })
  const home = await request('/')
  assert.equal(home.status, 200)
  assert.match(await home.text(), /%EF%BF%BD/)
  const cookie = await login()
  const response = await admin('/content/locations', {
    method: 'POST', body: original, key: randomUUID(), cookie,
  })
  assert.equal(response.status, 400)
  const migrated = await (await admin('/content/locations', { cookie })).json()
  assert.equal(migrated.length, 1)
  assert.equal(migrated[0].id, 1)
})

test('uses direct peer rate limits unless a proxy is explicitly trusted', async (t) => {
  const { admin } = await start(t)
  const attempt = (number) => admin('/session', {
    method: 'POST',
    body: { username, password: 'incorrect' },
    headers: { 'X-Forwarded-For': '192.0.2.' + number },
  })
  for (let index = 1; index <= 10; index++) assert.equal((await attempt(index)).status, 401)
  assert.equal((await attempt(11)).status, 429)
})

test('keeps trusted proxy clients separate and groups IPv6 clients by subnet', async (t) => {
  const { admin } = await start(t, { trustedProxyAddresses: '127.0.0.1' })
  const attempt = (address) => admin('/session', {
    method: 'POST',
    body: { username, password: 'incorrect' },
    headers: { 'X-Forwarded-For': address },
  })
  for (let index = 1; index <= 10; index++) assert.equal((await attempt('2001:db8::' + index)).status, 401)
  assert.equal((await attempt('2001:db8::11')).status, 429)
  assert.equal((await attempt('2001:db8:100::1')).status, 401)
  assert.equal((await attempt('192.0.2.31')).status, 401)
})

test('admin CSP follows Express routing and parser failures retain their 4xx statuses', async (t) => {
  const { request } = await start(t)
  const publicPolicy = (await request('/')).headers.get('content-security-policy')
  assert.ok(!publicPolicy.includes('unsafe-inline'))
  const alternateCase = await request('/AdMiN/api/session', { headers: { [adminRequestHeader]: '1' } })
  assert.equal(alternateCase.status, 200)
  assert.match(alternateCase.headers.get('content-security-policy'), /style-src 'self' 'unsafe-inline'/)
  const response = await request('/admin/api/session', {
    method: 'POST',
    headers: { [adminRequestHeader]: '1', 'Content-Type': 'application/json; charset=iso-8859-1' },
    body: '{}',
  })
  assert.equal(response.status, 415)
})

test('readiness reports missing compiled assets once and recovers when they return', async (t) => {
  const adminDir = await temporaryDirectory(t)
  const entry = 'assets/admin-entry.js'
  const css = 'assets/admin.css'
  const font = 'assets/admin.woff2'
  for (const directory of ['.vite', 'assets']) await mkdir(join(adminDir, directory))
  await writeFile(join(adminDir, 'index.html'), '<title>Admin test</title>')
  await writeFile(join(adminDir, '.vite/manifest.json'), JSON.stringify({
    'index.html': { file: entry, css: [css], assets: [font] },
  }))
  await writeFile(join(adminDir, entry), '')
  await writeFile(join(adminDir, css), '')
  await writeFile(join(adminDir, font), '')

  const diagnostics = []
  const { request } = await start(t, { adminDir, logger: { error: (...args) => diagnostics.push(args) } })
  assert.equal((await request('/healthz')).status, 200)
  await unlink(join(adminDir, font))
  assert.equal((await request('/healthz')).status, 503)
  assert.equal((await request('/healthz')).status, 503)
  assert.deepEqual(diagnostics, [['Readiness check failed', { component: 'admin assets', code: 'ENOENT' }]])
  await writeFile(join(adminDir, font), '')
  assert.equal((await request('/healthz')).status, 200)
})

test('rejects credential and proxy settings that the login form cannot safely use', () => {
  assert.throws(() => makeApp({ user: 'x'.repeat(101) }), /ADMIN_USER/)
  assert.throws(() => makeApp({ password: 'x'.repeat(257) }), /ADMIN_PASSWORD/)
  assert.throws(() => makeApp({ trustedProxyAddresses: '0.0.0.0/0' }), /TRUSTED_PROXY_ADDRESSES/)
})
