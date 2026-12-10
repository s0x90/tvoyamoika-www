import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { catalog, maxCatalogPosition, parseCoordinates } from '../shared/catalog.js'
import { company, needsCompanyName, readCompanyField } from '../shared/company.js'

const starterPrograms = [
  ['Активная пена', 'Размягчает дорожную грязь перед основной мойкой.', 'foam'],
  ['Мойка под давлением', 'Смывает пену и загрязнения с кузова и колёс.', 'pressure'],
  ['Воск', 'Помогает воде быстрее стекать с поверхности кузова.', 'drop'],
  ['Осмос', 'Финальное ополаскивание очищенной водой уменьшает разводы.', 'osmosis'],
]

const schemaVersion = 5
const starterProgramPositionStep = 10
const insertStarterProgram = "INSERT INTO entries (collection, content, published, position) VALUES ('programs', ?, ?, ?)"

function addDryingProgram(db) {
  const program = {
    title: 'Сушка',
    description: 'Поток воздуха сдувает капли воды с кузова после ополаскивания.',
    icon: 'drying',
    tariff: '',
  }
  const dryingTitles = new Set([
    program.title.toLowerCase(),
    'сушка воздухом',
    'сушка сжатым воздухом',
    'сушка кузова',
    'сушка кузова воздухом',
    'сушка автомобиля',
    'сушка машины',
    'воздушная сушка',
    'турбосушка',
    'турбо сушка',
    'обдув кузова',
    'обдув автомобиля',
    'обдув машины',
  ])
  const entries = db.prepare(`
    SELECT json_extract(content, '$.title') AS title, json_extract(content, '$.icon') AS icon, published, position
    FROM entries WHERE collection = 'programs'
  `).iterate()
  let lastPosition = 0
  let hasPublishedProgram = false
  for (const entry of entries) {
    const title = String(entry.title).toLowerCase().replace(/[\s\p{P}]+/gu, ' ').trim()
    if (entry.icon === program.icon || dryingTitles.has(title)) return
    lastPosition = Math.max(lastPosition, entry.position)
    hasPublishedProgram ||= entry.published === 1
  }

  const position = Math.min(lastPosition + starterProgramPositionStep, maxCatalogPosition)
  db.prepare(insertStarterProgram).run(JSON.stringify(program), Number(hasPublishedProgram), position)
}

function migrate(db) {
  db.exec('PRAGMA journal_mode = WAL; BEGIN IMMEDIATE;')
  const { user_version: version } = db.prepare('PRAGMA user_version').get()
  if (version > schemaVersion) throw new Error('Content database was created by a newer version')
  if (version === 0) {
    db.exec(`
      CREATE TABLE entries (
        id INTEGER PRIMARY KEY,
        collection TEXT NOT NULL CHECK (collection IN ('locations', 'programs')),
        content TEXT NOT NULL CHECK (json_valid(content)),
        published INTEGER NOT NULL CHECK (published IN (0, 1)),
        position INTEGER NOT NULL CHECK (position BETWEEN 0 AND ${maxCatalogPosition}),
        revision INTEGER NOT NULL DEFAULT 1
      ) STRICT;
      CREATE INDEX entries_order ON entries (collection, position, id);
    `)
    const seed = db.prepare(insertStarterProgram)
    starterPrograms.forEach(([title, description, icon], index) => {
      seed.run(JSON.stringify({ title, description, icon, tariff: '' }), 1, (index + 1) * starterProgramPositionStep)
    })
  }
  if (version < 2) {
    db.exec(`
      ALTER TABLE entries ADD COLUMN create_key TEXT;
      ALTER TABLE entries ADD COLUMN create_fingerprint TEXT;
      CREATE UNIQUE INDEX entries_create_key ON entries (collection, create_key);
    `)
  }
  if (version < 3) addDryingProgram(db)
  // Version 4 protected location coordinates without rewriting any rows.
  if (version < 5) {
    db.exec(`
      CREATE TABLE company_details (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        content TEXT NOT NULL CHECK (json_valid(content)),
        revision INTEGER NOT NULL DEFAULT 1
      ) STRICT;
      INSERT INTO company_details (id, content) VALUES (1, '{}');
    `)
  }
  if (version < schemaVersion) db.exec(`PRAGMA user_version = ${schemaVersion};`)
  db.exec('COMMIT;')
}

function contentRepository(db) {
  const entryColumns = 'id, content, published, position, revision'
  const byCollection = ' FROM entries WHERE collection = ?'
  const select = 'SELECT ' + entryColumns + byCollection
  const all = db.prepare('SELECT ' + entryColumns + ', create_key AS createKey' + byCollection + ' ORDER BY position, id')
  const publicEntries = db.prepare(select + ' AND published = 1 ORDER BY position, id')
  const one = db.prepare(select + ' AND id = ?')
  const byCreateKey = db.prepare(`
    SELECT ${entryColumns}, create_fingerprint
    FROM entries WHERE collection = ? AND create_key = ?
  `)
  const insert = db.prepare(`
    INSERT INTO entries (collection, content, published, position, create_key, create_fingerprint)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (collection, create_key) DO NOTHING
    RETURNING ${entryColumns}
  `)
  const readiness = db.prepare('SELECT id FROM entries LIMIT 1')
  const update = db.prepare(`
    UPDATE entries
    SET content = json_patch(?, CASE WHEN ? THEN json_object('coordinates', json_extract(content, '$.coordinates')) ELSE '{}' END),
        published = ?, position = ?, revision = revision + 1
    WHERE collection = ? AND id = ? AND revision = ?
    RETURNING ${entryColumns}
  `)
  const companyRecord = db.prepare('SELECT content, revision FROM company_details WHERE id = 1')
  const updateCompany = db.prepare(`
    UPDATE company_details SET content = ?, revision = revision + 1
    WHERE id = 1 AND revision = ? RETURNING content, revision
  `)
  const emptyCompany = Object.fromEntries(company.fields.map(({ key }) => [key, '']))
  const readCompany = ({ content, revision }) => ({ ...emptyCompany, ...JSON.parse(content), revision })
  const readEntry = ({ content, published, ...metadata }) => ({
    ...JSON.parse(content),
    ...metadata,
    published: Boolean(published),
  })

  return {
    list(collection, publishedOnly = false) {
      return (publishedOnly ? publicEntries : all).all(collection).map(readEntry)
    },
    create(collection, { content, published, position }, key) {
      const serialized = JSON.stringify(content)
      const fingerprint = createHash('sha256').update(JSON.stringify([serialized, published, position])).digest('hex')
      const entry = insert.get(collection, serialized, Number(published), position, key, fingerprint)
      if (entry) return { entry: readEntry(entry), created: true }

      const { create_fingerprint: recorded, ...previous } = byCreateKey.get(collection, key)
      return { entry: recorded === fingerprint ? readEntry(previous) : null, created: false }
    },
    update(collection, id, { content, published, position, revision, preserveCoordinates = false }) {
      const entry = update.get(JSON.stringify(content), Number(preserveCoordinates), Number(published), position, collection, id, revision)
      return { entry: entry && readEntry(entry), exists: Boolean(entry ?? one.get(collection, id)) }
    },
    company: () => readCompany(companyRecord.get()),
    updateCompany({ content, revision }) {
      const serialized = JSON.stringify(content)
      const saved = updateCompany.get(serialized, revision)
      if (saved) return readCompany(saved)
      const current = companyRecord.get()
      return current.content === serialized ? readCompany(current) : null
    },
    ready() {
      readiness.get()
      if (!companyRecord.get()) throw new Error('Missing company details record')
    },
    close: () => db.close(),
  }
}

export function openContent(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path, { timeout: 5000 })
  try {
    migrate(db)
    return contentRepository(db)
  } catch (error) {
    try {
      // Closing also rolls back any unfinished migration.
      db.close()
    } catch (closeError) {
      throw new AggregateError([error, closeError], 'Could not initialize or close the content database')
    }
    throw error
  }
}

function readText(value, { max, required }) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text.isWellFormed() && text.length <= max && (!required || text.length > 0) ? text : null
}

const validRevision = (revision) => Number.isSafeInteger(revision) && revision >= 1

export function readCompanySubmission(body) {
  if (!body || !validRevision(body.revision)) return null
  const content = {}
  for (const field of company.fields) {
    const { value, error } = readCompanyField(field, body[field.key])
    if (error) return null
    content[field.key] = value
  }
  if (needsCompanyName(content)) return null
  return { content, revision: body.revision }
}

export function readSubmission(collection, body, existing) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  if (typeof body.published !== 'boolean' || !Number.isInteger(body.position) ||
      body.position < 0 || body.position > maxCatalogPosition) return null
  if (existing && !validRevision(body.revision)) return null

  const content = {}
  for (const field of catalog[collection].fields) {
    const { key, options } = field
    // Omit empty coordinates so retries of older create requests keep their original fingerprint.
    if (key === 'coordinates' && body[key] === undefined) continue
    const value = readText(body[key], field)
    if (value === null) return null
    if (options && !options.some((option) => option.value === value)) return null
    if (key === 'coordinates') {
      if (!value) continue
      if (!parseCoordinates(value)) return null
    }
    content[key] = value
  }

  const preserveCoordinates = existing && collection === 'locations' && body.coordinates === undefined
  return { content, published: body.published, position: body.position, revision: body.revision, preserveCoordinates }
}
