import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { adminRequestHeader, idempotencyHeader } from '../shared/admin-contract.js'
import { makeApp } from '../server/app.js'
import { locationMapEmbedUrl, locationMapUrl, locationsMapEmbedUrl } from '../server/yandex-maps.js'
import { brand, colors } from '../shared/brand.js'
import { credentials, location, startTestApp, temporaryDirectory } from './fixtures.js'

const { username, password } = credentials

async function start(t, options, directory) {
  const { baseURL, stop } = await startTestApp(options)
  if (directory) directory.beforeRemoval(stop)
  else t.after(stop)
  function request(path, options) {
    return fetch(baseURL + path, options)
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

test('serves the public homepage, shared palette, static assets, and HTML 404', async (t) => {
  const { request } = await start(t)
  const home = await request('/')
  assert.equal(home.status, 200)
  assert.equal(home.headers.get('cache-control'), 'no-cache')
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(home.headers.get('x-powered-by'), null)
  const html = await home.text()
  assert.match(html, /<html lang="ru">/)
  assert.match(html, /Активная пена/)
  assert.match(html, /Адреса пока не опубликованы/)
  assert.ok(html.includes(brand.accountUrl))

  const stylesheet = await request('/brand.css')
  assert.match(stylesheet.headers.get('content-type'), /^text\/css/)
  const css = await stylesheet.text()
  for (const [key, value] of Object.entries(colors)) assert.ok(css.includes(`--wash-${key}:${value}`), key)

  const favicon = await request(brand.logoUrl)
  assert.equal(favicon.status, 200)
  assert.match(favicon.headers.get('cache-control'), /max-age=3600/)
  await favicon.arrayBuffer()

  for (const variant of ['wide', 'uhd']) {
    const source = html.match(new RegExp(`data-${variant}-src="(/static/media/hero-${variant}\\.[a-f0-9]{12}\\.mp4)"`))
    assert.ok(source, `homepage references the ${variant} hero clip`)
    const [, videoPath] = source
    const clip = await request(videoPath, { headers: { Range: 'bytes=0-63' } })
    assert.equal(clip.status, 206, videoPath)
    assert.equal(clip.headers.get('content-type'), 'video/mp4')
    assert.equal(clip.headers.get('cache-control'), 'public, max-age=31536000, immutable')
    assert.match(clip.headers.get('content-range'), /^bytes 0-63\/\d+$/)
    assert.equal((await clip.arrayBuffer()).byteLength, 64)
  }

  const missing = await request('/missing-page')
  assert.equal(missing.status, 404)
  assert.match(await missing.text(), /<h1>Страница не найдена<\/h1>/)
})

test('requires the admin request header and a live session, rotates the cookie, and clears it on logout', async (t) => {
  const { request, admin } = await start(t, { secureCookies: true })
  const rejected = await request('/admin/api/session')
  assert.equal(rejected.status, 403)
  assert.equal(rejected.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await (await admin('/session')).json(), { user: null })
  assert.equal((await admin('/content/locations')).status, 401)

  const incorrect = await admin('/session', { method: 'POST', body: { username, password: 123 } })
  assert.equal(incorrect.status, 401)
  assert.equal(incorrect.headers.get('set-cookie'), null)

  const first = await admin('/session', { method: 'POST', body: credentials })
  assert.equal(first.status, 200)
  assert.deepEqual(await first.json(), { user: username })
  const setCookie = first.headers.get('set-cookie')
  assert.match(setCookie, /^tvoyamoika_admin=[0-9a-f]{64};/)
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/admin', 'Max-Age=28800']) {
    assert.ok(setCookie.split('; ').includes(attribute), attribute)
  }
  const original = setCookie.split(';', 1)[0]
  assert.deepEqual(await (await admin('/session', { cookie: original })).json(), { user: username })

  const renewed = await admin('/session', { method: 'POST', body: credentials, cookie: original })
  assert.equal(renewed.status, 200)
  const cookie = renewed.headers.get('set-cookie').split(';', 1)[0]
  assert.notEqual(cookie, original)
  assert.equal((await admin('/content/locations', { cookie: original })).status, 401)

  const loggedOut = await admin('/session', { method: 'DELETE', cookie })
  assert.equal(loggedOut.status, 204)
  assert.match(loggedOut.headers.get('set-cookie'), /^tvoyamoika_admin=;.*Expires=Thu, 01 Jan 1970/)
  assert.deepEqual(await (await admin('/session', { cookie })).json(), { user: null })
  assert.equal((await admin('/content/locations', { cookie })).status, 401)
})

test('expires admin sessions after eight hours of monotonic time', async (t) => {
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  const { admin, login } = await start(t)
  const cookie = await login()
  now += 8 * 60 * 60 * 1000 - 1
  assert.deepEqual(await (await admin('/session', { cookie })).json(), { user: username })
  now++
  assert.deepEqual(await (await admin('/session', { cookie })).json(), { user: null })
  assert.equal((await admin('/content/locations', { cookie })).status, 401)
})

test('keeps the public site available when admin sign-in is disabled', async (t) => {
  const { request, admin } = await start(t, { password: '' })
  const response = await admin('/session', { method: 'POST', body: credentials })
  assert.equal(response.status, 503)
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal((await request('/')).status, 200)
})

test('edits company details with a live session and renders only the saved fields in the footer', async (t) => {
  const { admin, login, request } = await start(t)
  const homepage = async () => (await request('/')).text()
  assert.doesNotMatch(await homepage(), /footer-company/)
  assert.equal((await admin('/company')).status, 401)
  assert.equal((await admin('/company', { method: 'PUT', body: {} })).status, 401)
  const cookie = await login()
  const empty = await (await admin('/company', { cookie })).json()
  const update = (body) => admin('/company', { method: 'PUT', body, cookie })
  const named = { ...empty, name: 'Мойка' }
  for (const body of [
    {}, { ...empty, inn: '0123456789' }, { ...empty, name: 123 }, { ...empty, name: 'x'.repeat(181) },
    { ...named, inn: '01234567890' }, { ...named, inn: '٠١٢٣٤٥٦٧٨٩' },
    { ...named, kpp: '0123ab001' }, { ...named, kpp: '0123АB001' }, { ...named, kpp: 'A12345001' },
    { ...named, ogrn: '01234567890123' }, { ...named, ogrn: '012345678901A' },
    { ...named, address: 'x'.repeat(321) }, { ...named, address: 'д. \uD800' }, { ...named, address: 'д. \uDC00' },
  ]) assert.equal((await update(body)).status, 400)

  const details = {
    ...empty, name: '  ООО «Мойка & сервис»  ', inn: ' 0123456789 ', kpp: ' 0123AB001 ',
    ogrn: ' 0123456789012 ', address: 'г. Уфа, ул. Садовая, д. 1 🏢',
  }
  const response = await update(details)
  assert.equal(response.status, 200)
  const saved = await response.json()
  assert.deepEqual(saved, {
    name: 'ООО «Мойка & сервис»', inn: '0123456789', kpp: '0123AB001', ogrn: '0123456789012',
    address: details.address, revision: empty.revision + 1,
  })
  assert.deepEqual(await (await update(details)).json(), saved)
  assert.equal((await update({ ...details, address: 'Другой адрес' })).status, 409)
  assert.deepEqual(await (await admin('/company', { cookie })).json(), saved)
  const html = await homepage()
  assert.match(html, /<p>ООО «Мойка &amp; сервис»<\/p>/)
  assert.match(html, /<dt>ИНН<\/dt><dd>0123456789<\/dd>/)
  assert.ok(html.includes(details.address))
  assert.match(html, /<dt>КПП<\/dt><dd>0123AB001<\/dd>/)

  const nameOnly = await update({ ...empty, name: saved.name, revision: saved.revision })
  assert.equal(nameOnly.status, 200)
  assert.doesNotMatch(await homepage(), /<dt>ИНН<\/dt>/)
  assert.doesNotMatch(await homepage(), /<dt>КПП<\/dt>/)
  const { revision } = await nameOnly.json()
  assert.equal((await update({ ...empty, revision })).status, 200)
  assert.doesNotMatch(await homepage(), /footer-company/)
})

test('rejects invalid catalog writes and returns an API 404 for missing entries and collections', async (t) => {
  const { admin, login, request } = await start(t)
  const cookie = await login()
  assert.equal((await admin('/content/unknown', { cookie })).status, 404)
  assert.equal((await admin('/unknown', { cookie })).status, 404)
  assert.equal((await admin('/content/locations', { method: 'POST', body: location, cookie })).status, 400)
  assert.equal((await admin('/content/locations', { method: 'POST', body: location, cookie, key: 'invalid' })).status, 400)
  assert.equal((await admin('/content/locations', { method: 'POST', body: {}, cookie })).status, 400)

  for (const [id, body, status] of [['1.5', location, 404], [999, location, 400], [999, { ...location, revision: 1 }, 404]]) {
    assert.equal((await admin('/content/locations/' + id, { method: 'PUT', body, cookie })).status, status)
  }
  const headers = { [adminRequestHeader]: '1', Cookie: cookie, 'Content-Type': 'application/json' }
  for (const [body, status] of [['{', 400], [JSON.stringify({ title: 'x'.repeat(8192) }), 413]]) {
    const response = await request('/admin/api/content/locations', { method: 'POST', headers, body })
    assert.equal(response.status, status)
    assert.equal(typeof (await response.json()).message, 'string')
  }
  assert.deepEqual(await (await admin('/content/locations', { cookie })).json(), [])
})

test('orders published programs and renders tariffs and operator text safely', async (t) => {
  const { admin, login, request } = await start(t)
  const cookie = await login()
  const draft = { title: 'Скрытый режим', description: 'Описание', icon: 'drop', tariff: '', published: false, position: 0 }
  const first = { ...draft, title: 'Программа <Тест>', tariff: '20 ₽/мин', published: true }
  const second = { ...first, title: 'Вторая программа', tariff: '' }
  const endpoint = '/content/programs'
  for (const body of [draft, first, second]) {
    assert.equal((await admin(endpoint, { method: 'POST', body, cookie, key: randomUUID() })).status, 201)
  }
  const rows = await (await admin(endpoint, { cookie })).json()
  assert.deepEqual(rows.slice(0, 3).map(({ title }) => title), [draft.title, first.title, second.title])

  const html = await (await request('/')).text()
  assert.ok(!html.includes(draft.title))
  assert.ok(!html.includes(first.title))
  assert.match(html, /Программа &lt;Тест&gt;[\s\S]*20 ₽\/мин[\s\S]*Вторая программа[\s\S]*Активная пена/)

  for (const row of rows.filter(({ published }) => published)) {
    const response = await admin(endpoint + '/' + row.id, { method: 'PUT', body: { ...row, published: false }, cookie })
    assert.equal(response.status, 200)
  }
  assert.match(await (await request('/')).text(), /Список программ пока не опубликован/)
})

test('retrying an interrupted create returns one row and cannot overwrite its content', async (t) => {
  const { admin, login, request } = await start(t)
  const cookie = await login()
  const key = randomUUID()
  const create = (body) => admin('/content/locations', { method: 'POST', body, cookie, key })
  const inputs = [location, { ...location, coordinates: '' }]
  const results = await Promise.all(inputs.map(create))
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 201])
  const winner = results.findIndex(({ status }) => status === 201)
  const [entry, replay] = await Promise.all([results[winner].json(), results[1 - winner].json()])
  assert.equal(entry.coordinates, inputs[winner].coordinates || undefined)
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

test('builds the Yandex map from published pins and keeps address-only links', async (t) => {
  const { admin, login, request } = await start(t)
  const cookie = await login()
  const endpoint = '/content/locations'
  const create = async (coordinates, published) => {
    const body = { ...location, coordinates, published }
    const response = await admin(endpoint, { method: 'POST', body, cookie, key: randomUUID() })
    assert.equal(response.status, 201)
    return response.json()
  }
  const pin = await create('54.74, 55.79', true)
  const secondPin = await create('54.49, 55.90', true)
  await create('54.63, 55.91', false)
  await create(undefined, true)

  const home = await request('/')
  assert.match(home.headers.get('content-security-policy'), /frame-src https:\/\/yandex\.ru$/)
  const html = await home.text()
  const mapUrl = (page, pattern) => new URL(page.match(pattern)[1].replaceAll('&amp;', '&'))
  const widgetUrl = mapUrl(html, /<iframe src="([^"]+)"/)
  const overviewSrc = /data-overview-src="([^"]+)"/
  const overviewHref = /data-hero-map-link href="([^"]+)"/
  const overview = mapUrl(html, overviewSrc)
  const external = mapUrl(html, overviewHref)
  assert.equal(widgetUrl.searchParams.get('pt'), '55.79,54.74~55.9,54.49')
  assert.equal(widgetUrl.searchParams.get('scroll'), 'false')
  assert.equal(overview.href, widgetUrl.href)
  assert.equal(external.pathname, '/maps/')
  assert.deepEqual([...external.searchParams], [...overview.searchParams].filter(([key]) => key !== 'scroll'))
  assert.ok(html.includes('https://yandex.ru/maps/?pt=55.79%2C54.74'))
  const address = new URLSearchParams({ text: `${location.city}, ${location.address}` })
  assert.ok(html.includes('https://yandex.ru/maps/?' + address))
  assert.doesNotMatch(html, /55\.91%2C54\.63/)

  const cleared = await admin(endpoint + '/' + pin.id, { method: 'PUT', body: { ...pin, coordinates: '' }, cookie })
  assert.equal(cleared.status, 200)
  const singlePin = await (await request('/')).text()
  assert.doesNotMatch(singlePin, /55\.79%2C54\.74/)
  assert.equal(mapUrl(singlePin, overviewSrc).searchParams.get('z'), '15')
  assert.equal(mapUrl(singlePin, overviewHref).searchParams.get('z'), '15')
  assert.equal(mapUrl(singlePin, /<iframe src="([^"]+)"/).searchParams.get('z'), '16')
  assert.match(singlePin, /data-map-src="[^"]+z=16&amp;/)

  const unpublished = await admin(endpoint + '/' + secondPin.id, { method: 'PUT', body: { ...secondPin, published: false }, cookie })
  assert.equal(unpublished.status, 200)
  const withoutPins = await request('/')
  assert.match(withoutPins.headers.get('content-security-policy'), /frame-src https:\/\/yandex\.ru$/)
  const withoutWidget = await withoutPins.text()
  assert.doesNotMatch(withoutWidget, /<iframe src=/)
  assert.ok(withoutWidget.includes('https://yandex.ru/maps/?' + address))
  assert.equal(mapUrl(withoutWidget, overviewHref).searchParams.get('text'), `${location.city}, ${location.address}`)
  assert.ok(withoutWidget.includes('data-map-src="https://yandex.ru/map-widget/v1/?' + address + '&amp;mode=search&amp;scroll=false"'))
})

test('fits nearby pins across the antimeridian and serializes small coordinates in decimal notation', () => {
  const location = { coordinates: '0.0000001, 179.99' }
  const widgetUrl = new URL(locationsMapEmbedUrl([location, { coordinates: '0, -179.99' }]))
  assert.equal(widgetUrl.searchParams.get('pt'), '179.99,0.0000001~-179.99,0')
  assert.equal(Math.abs(Number(widgetUrl.searchParams.get('ll').split(',')[0])), 180)
  assert.ok(Number(widgetUrl.searchParams.get('z')) >= 13)
  assert.equal(new URL(locationMapUrl(location)).searchParams.get('pt'), '179.99,0.0000001')
  const detail = new URL(locationMapEmbedUrl(location))
  assert.equal(detail.searchParams.get('ll'), '179.99,0.0000001')
  assert.equal(detail.searchParams.get('pt'), '179.99,0.0000001')
  assert.equal(detail.searchParams.get('z'), '16')
  assert.equal(detail.searchParams.get('scroll'), 'false')
})

test('omits an oversized widget while keeping individual location links', () => {
  const locations = Array.from({ length: 100 }, (_, index) => ({
    coordinates: `54.123456, 55.123456${index}`,
  }))
  function* oversizedCatalog() {
    yield* locations
    assert.fail('Widget generation kept scanning after the URL exceeded its budget')
  }
  assert.equal(locationsMapEmbedUrl(oversizedCatalog()), null)
  assert.equal(new URL(locationMapUrl(locations.at(-1))).searchParams.get('pt'), '55.12345699,54.123456')
  const repeatedPin = new URL(locationsMapEmbedUrl(locations.map(() => locations[0])))
  assert.equal(repeatedPin.searchParams.get('pt'), '55.123456,54.123456')
})

test('migrates the original database and keeps public rendering available for legacy malformed text', async (t) => {
  const directory = await temporaryDirectory(t)
  const dbPath = join(directory.path, 'v1.sqlite')
  const original = { ...location, address: 'ул. Старая ' + String.fromCharCode(0xd800) }
  const initialDb = new DatabaseSync(dbPath)
  try {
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
    initialDb.prepare('INSERT INTO entries (collection, content, published, position) VALUES (?, ?, 1, 10)')
      .run('locations', JSON.stringify(original))
  } finally {
    initialDb.close()
  }

  const { admin, login, request } = await start(t, { dbPath }, directory)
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
  const directory = await temporaryDirectory(t)
  const adminDir = directory.path
  const entry = 'assets/admin-entry.js'
  const css = 'assets/admin.css'
  const font = 'assets/admin.woff2'
  for (const subdirectory of ['.vite', 'assets']) await mkdir(join(adminDir, subdirectory))
  await writeFile(join(adminDir, 'index.html'), '<title>Admin test</title>')
  await writeFile(join(adminDir, '.vite/manifest.json'), JSON.stringify({
    'index.html': { file: entry, css: [css], assets: [font] },
  }))
  await writeFile(join(adminDir, entry), '')
  await writeFile(join(adminDir, css), '')
  await writeFile(join(adminDir, font), '')

  const diagnostics = []
  const { request } = await start(t, { adminDir, logger: { error: (...args) => diagnostics.push(args) } }, directory)
  const ready = await request('/healthz')
  assert.equal(ready.status, 200)
  assert.equal(ready.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await ready.json(), { status: 'ok' })
  const admin = await request('/admin')
  assert.equal(admin.status, 200)
  assert.equal(admin.headers.get('cache-control'), 'no-store')
  assert.match(await admin.text(), /Admin test/)
  const asset = await request('/admin/' + entry)
  assert.equal(asset.status, 200)
  assert.match(asset.headers.get('cache-control'), /max-age=31536000, immutable/)
  await asset.text()

  await unlink(join(adminDir, font))
  const unavailable = await request('/healthz')
  assert.equal(unavailable.status, 503)
  assert.deepEqual(await unavailable.json(), { status: 'unavailable' })
  assert.equal((await request('/healthz')).status, 503)
  assert.deepEqual(diagnostics, [['Readiness check failed', { component: 'admin assets', code: 'ENOENT' }]])
  await writeFile(join(adminDir, font), '')
  assert.equal((await request('/healthz')).status, 200)
})

test('reports a catalog failure without exposing database errors to users', async (t) => {
  const directory = await temporaryDirectory(t)
  const dbPath = join(directory.path, 'catalog.sqlite')
  const readinessErrors = []
  const { admin, login, request } = await start(t, {
    dbPath,
    logger: { error: (...args) => readinessErrors.push(args) },
  }, directory)
  const consoleErrors = t.mock.method(console, 'error', () => {})
  const cookie = await login()
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('DROP TABLE entries')
  } finally {
    db.close()
  }

  assert.equal((await request('/healthz')).status, 503)
  assert.equal(readinessErrors[0]?.[1].component, 'catalog')
  const home = await request('/')
  assert.equal(home.status, 500)
  assert.match(await home.text(), /<h1>Не удалось загрузить страницу<\/h1>/)
  const api = await admin('/content/locations', { cookie })
  assert.equal(api.status, 500)
  assert.deepEqual(await api.json(), { message: 'Ошибка сервера. Попробуйте позже.' })
  assert.equal(consoleErrors.mock.callCount(), 2)
})

test('rejects credential and proxy settings that the login form cannot safely use', () => {
  assert.throws(() => makeApp({ user: 'x'.repeat(101) }), /ADMIN_USER/)
  assert.throws(() => makeApp({ password: 'x'.repeat(257) }), /ADMIN_PASSWORD/)
  assert.throws(() => makeApp({ trustedProxyAddresses: '0.0.0.0/0' }), /TRUSTED_PROXY_ADDRESSES/)
})
