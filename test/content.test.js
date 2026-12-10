import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { openContent, readCompanySubmission, readSubmission } from '../server/content.js'
import { catalog, maxCatalogPosition } from '../shared/catalog.js'
import { location, temporaryDirectory } from './fixtures.js'

const backupPath = fileURLToPath(new URL('../server/backup.js', import.meta.url))
const exec = promisify(execFile)
const runBackup = (dbPath, tempDir) => exec(process.execPath, ['--disable-warning=ExperimentalWarning', backupPath], {
  env: { ...process.env, DB_PATH: dbPath, TMPDIR: tempDir, TMP: tempDir, TEMP: tempDir },
  encoding: 'buffer',
})

test('normalizes catalog fields and only returns editable content', () => {
  const { content, published, position, revision } = readSubmission('locations', {
    ...location, title: `  ${location.title}  `, hours: ' ', id: 9, position: maxCatalogPosition, revision: 2,
  }, true)
  assert.deepEqual(content, { title: location.title, city: location.city, address: location.address, hours: '' })
  assert.deepEqual({ published, position, revision }, { published: false, position: maxCatalogPosition, revision: 2 })
})

test('rejects invalid bodies, field values, publication flags, positions and revisions', () => {
  for (const body of [null, 'location', [], { ...location, published: 'true' }]) {
    assert.equal(readSubmission('locations', body, false), null)
  }
  for (const position of [-1, 1.5, '1', maxCatalogPosition + 1]) {
    assert.equal(readSubmission('locations', { ...location, position }, false), null)
  }
  for (const revision of [undefined, 0, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(readSubmission('locations', { ...location, revision }, true), null)
  }
  for (const { key, max, required } of catalog.locations.fields.filter(({ key }) => key !== 'coordinates')) {
    const invalid = [undefined, 1, '\ud800', 'x'.repeat(max + 1)]
    if (required) invalid.push('   ')
    for (const value of invalid) {
      assert.equal(readSubmission('locations', { ...location, [key]: value }, false), null, key)
    }
    assert.equal(readSubmission('locations', { ...location, [key]: 'x'.repeat(max) }, false).content[key].length, max)
  }
  const submitCoordinates = (coordinates) => readSubmission('locations', { ...location, coordinates }, false)
  for (const value of [null, 123, '54.7', '91, 55.8', '54.7, -181', '1e1, 2', '1, 2, 3',
    '90.000000000000001, 55.8', '54.7, -180.000000000000001']) {
    assert.equal(submitCoordinates(value), null)
  }
  assert.equal(submitCoordinates('-90.0000, 180.000').content.coordinates, '-90.0000, 180.000')
  assert.equal(submitCoordinates(' 54.740482, 55.798394 ').content.coordinates, '54.740482, 55.798394')
  assert.equal(submitCoordinates(' ').content.coordinates, undefined)
  const program = { title: 'Режим', description: 'Описание', tariff: '', published: true, position: 0 }
  const iconField = catalog.programs.fields.find(({ key }) => key === 'icon')
  for (const { value: icon } of iconField.options) {
    assert.equal(readSubmission('programs', { ...program, icon }, false).content.icon, icon)
  }
  assert.equal(readSubmission('programs', { ...program, icon: 'unknown' }, false), null)
})

test('persists catalog records across restarts and seeds starter programs only once', async (t) => {
  const directory = await temporaryDirectory(t)
  const path = join(directory.path, 'nested', 'catalog.sqlite')
  const key = randomUUID()
  const submission = readSubmission('locations', { ...location, published: true }, false)
  let starters, entry
  const initial = openContent(path)
  try {
    starters = initial.list('programs')
    assert.equal(starters.length, 5)
    assert.equal(starters.at(-1).title, 'Сушка')
    assert.equal(starters.at(-1).icon, 'drying')
    assert.ok(starters.every(({ published, tariff }) => published && tariff === ''))
    entry = initial.create('locations', submission, key).entry
  } finally {
    initial.close()
  }

  const reopened = openContent(path)
  directory.beforeRemoval(reopened.close)
  assert.deepEqual(reopened.list('programs'), starters)
  assert.deepEqual(reopened.list('locations', true), [entry])
  assert.deepEqual(reopened.create('locations', submission, key), { entry, created: false })
})

test('preserves omitted coordinates on updates and accepts interrupted legacy create retries', (t) => {
  const db = openContent(':memory:')
  t.after(db.close)
  const key = randomUUID()
  const legacy = {
    content: { title: location.title, city: location.city, address: location.address, hours: location.hours },
    published: location.published,
    position: location.position,
  }
  const { entry } = db.create('locations', legacy, key)
  for (const body of [location, { ...location, coordinates: ' ' }]) {
    assert.deepEqual(db.create('locations', readSubmission('locations', body, false), key), { entry, created: false })
  }

  const updateLocation = (fields) => db.update('locations', entry.id, readSubmission('locations', { ...location, ...fields }, true))
  const coordinates = '54.740482, 55.798394'
  assert.equal(updateLocation({ coordinates, revision: 1 }).entry.coordinates, coordinates)
  assert.deepEqual(updateLocation({ coordinates: '', revision: 1 }), { entry: undefined, exists: true })
  const retained = updateLocation({ title: 'Новый адрес', revision: 2 }).entry
  assert.equal(retained.coordinates, coordinates)
  assert.equal(retained.title, 'Новый адрес')
  const cleared = updateLocation({ coordinates: ' ', revision: 3 }).entry
  assert.equal(Object.hasOwn(cleared, 'coordinates'), false)
  assert.deepEqual(db.list('locations').map(({ createKey, ...row }) => row), [cleared])
})

test('upgrades catalog v2 without duplicating drying programs or publishing a hidden catalog', async (t) => {
  const { path, beforeRemoval } = await temporaryDirectory(t)
  const cases = [
    { title: 'Своя программа', published: true, addDrying: true },
    { title: 'Своя программа', published: false, addDrying: true },
    { title: 'СУШКА', published: false, addDrying: false },
    { title: 'Сушка воздухом', published: true, addDrying: false },
    { title: 'Сушка (воздухом)', published: true, addDrying: false },
    { title: 'Сушка автомобиля', published: true, addDrying: false },
    { title: 'Турбо-сушка', published: true, addDrying: false },
    { title: 'Обдув кузова', published: true, addDrying: false },
    { title: 'Воск + сушка', published: true, addDrying: true },
  ]
  for (const [index, { title, published, addDrying }] of cases.entries()) {
    const dbPath = join(path, `${index}.sqlite`)
    openContent(dbPath).close()
    const db = new DatabaseSync(dbPath)
    const existing = { title, description: 'Описание', icon: 'drop', tariff: '25 ₽/мин' }
    try {
      // Versions 2 through 4 share the same table schema.
      db.exec('PRAGMA user_version = 2; DROP TABLE company_details; DELETE FROM entries;')
      db.prepare(`
        INSERT INTO entries (collection, content, published, position, revision)
        VALUES ('programs', ?, ?, ?, 2)
      `).run(JSON.stringify(existing), Number(published), maxCatalogPosition)
    } finally {
      db.close()
    }

    const upgraded = openContent(dbPath)
    let entries
    try {
      entries = upgraded.list('programs')
      assert.deepEqual(upgraded.list('programs', true).map(({ title }) => title),
        entries.filter((entry) => entry.published).map(({ title }) => title))
    } finally {
      upgraded.close()
    }
    assert.deepEqual(entries[0], {
      ...existing, id: 1, position: maxCatalogPosition, revision: 2, published, createKey: null,
    })
    assert.equal(entries.length, addDrying ? 2 : 1)
    if (addDrying) {
      assert.equal(entries[1].title, 'Сушка')
      assert.equal(entries[1].position, maxCatalogPosition)
      assert.equal(entries[1].published, published)
      assert.equal(entries[1].tariff, '')
    }

    const reopened = openContent(dbPath)
    beforeRemoval(reopened.close)
    assert.deepEqual(reopened.list('programs'), entries)
  }
})

test('advances catalog v3 without rewriting its entries and persists coordinates after upgrade', async (t) => {
  const directory = await temporaryDirectory(t)
  const path = join(directory.path, 'v3.sqlite')
  const key = randomUUID()
  const { content, published, position } = readSubmission('locations', location, false)
  const legacyDb = openContent(path)
  let legacyLocations, legacyPrograms
  try {
    legacyDb.create('locations', { content, published, position }, key)
    legacyDb.create('programs', {
      content: { title: 'Своя программа', description: 'Описание', icon: 'drop', tariff: '25 ₽/мин' },
      published: false,
      position: 100,
    }, randomUUID())
    legacyLocations = legacyDb.list('locations')
    legacyPrograms = legacyDb.list('programs')
  } finally {
    legacyDb.close()
  }

  const storage = new DatabaseSync(path)
  directory.beforeRemoval(() => storage.close())
  storage.exec('PRAGMA user_version = 3; DROP TABLE company_details;')
  const inspectEntrySchema = storage.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name = 'entries' ORDER BY name")
  const storedSchema = inspectEntrySchema.all()
  const inspectEntries = storage.prepare('SELECT * FROM entries ORDER BY id')
  const storedEntries = inspectEntries.all()
  const upgraded = openContent(path)
  const firstLocation = legacyLocations[0]
  const coordinates = '54.740482, 55.798394'
  try {
    assert.deepEqual(inspectEntrySchema.all(), storedSchema)
    assert.deepEqual(inspectEntries.all(), storedEntries)
    assert.deepEqual(upgraded.list('locations'), legacyLocations)
    assert.deepEqual(upgraded.list('programs'), legacyPrograms)

    const submission = readSubmission('locations', { ...firstLocation, coordinates, published: true }, true)
    const { entry } = upgraded.update('locations', firstLocation.id, submission)
    assert.equal(entry.coordinates, coordinates)
  } finally {
    upgraded.close()
  }

  const reopened = openContent(path)
  directory.beforeRemoval(reopened.close)
  assert.deepEqual(reopened.list('locations', true), [{
    ...content, id: firstLocation.id, position, published: true, revision: firstLocation.revision + 1, coordinates,
  }])
})

test('upgrades catalog v4 and persists company details without modifying the catalog', async (t) => {
  const directory = await temporaryDirectory(t)
  const path = join(directory.path, 'v4.sqlite')
  const initial = openContent(path)
  const programs = initial.list('programs')
  const entry = initial.create('locations', readSubmission('locations', {
    ...location, coordinates: '54.740482, 55.798394',
  }, false), randomUUID()).entry
  initial.close()

  const storage = new DatabaseSync(path)
  storage.exec('PRAGMA user_version = 4; DROP TABLE company_details;')
  storage.close()

  const upgraded = openContent(path)
  let saved
  try {
    const empty = upgraded.company()
    assert.deepEqual(empty, { name: '', inn: '', kpp: '', ogrn: '', address: '', revision: 1 })
    saved = upgraded.updateCompany(readCompanySubmission({ ...empty, name: 'ООО «Мойка»' }))
    assert.equal(saved.revision, 2)
  } finally {
    upgraded.close()
  }

  const reopened = openContent(path)
  directory.beforeRemoval(reopened.close)
  const reopenedStorage = new DatabaseSync(path, { readOnly: true })
  directory.beforeRemoval(() => reopenedStorage.close())
  assert.equal(reopenedStorage.prepare('PRAGMA user_version').get().user_version, 5)
  assert.deepEqual(reopened.company(), saved)
  assert.deepEqual(reopened.list('locations').map(({ createKey, ...row }) => row), [entry])
  assert.deepEqual(reopened.list('programs'), programs)
})

test('refuses databases from a newer version and leaves their version intact', async (t) => {
  const directory = await temporaryDirectory(t)
  const path = join(directory.path, 'newer.sqlite')
  const db = new DatabaseSync(path)
  directory.beforeRemoval(() => db.close())
  db.exec('PRAGMA user_version = 123')
  assert.throws(() => openContent(path), /created by a newer version/)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 123)
})

test('backs up committed WAL data to a standalone SQLite file and removes temporary snapshots', async (t) => {
  const directory = await temporaryDirectory(t)
  const scratch = await mkdtemp(join(directory.path, 'scratch-'))
  const dbPath = join(directory.path, 'live.sqlite')
  const live = openContent(dbPath)
  directory.beforeRemoval(live.close)
  const submission = readSubmission('locations', location, false)
  const { entry } = live.create('locations', submission, randomUUID())

  const { stdout, stderr } = await runBackup(dbPath, scratch)
  assert.equal(stderr.length, 0)
  const path = join(directory.path, 'backup.sqlite')
  await writeFile(path, stdout)
  const backup = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(backup.prepare('PRAGMA quick_check').get().quick_check, 'ok')
    assert.equal(backup.prepare('PRAGMA journal_mode').get().journal_mode, 'delete')
    const row = backup.prepare('SELECT id, content, published FROM entries WHERE id = ?').get(entry.id)
    assert.deepEqual(JSON.parse(row.content), submission.content)
    assert.equal(row.published, 0)
  } finally {
    backup.close()
  }
  assert.deepEqual(await readdir(scratch), [])
})

test('fails backups with a missing source without emitting a partial file or leaving temporary data', async (t) => {
  const { path } = await temporaryDirectory(t)
  for (const dbPath of ['', join(path, 'missing.sqlite')]) {
    await assert.rejects(runBackup(dbPath, path), { code: 1, stdout: Buffer.alloc(0) })
    assert.deepEqual(await readdir(path), [])
  }
})
