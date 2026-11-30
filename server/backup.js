import { createReadStream } from 'node:fs'
import { mkdtemp, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { pipeline } from 'node:stream/promises'

const sourcePath = process.env.DB_PATH
if (!sourcePath) throw new Error('DB_PATH is required for backups')

const folder = await mkdtemp(join(tmpdir(), 'tvoyamoika-backup-'))
const snapshot = join(folder, 'content.sqlite')
try {
  const source = new DatabaseSync(sourcePath, { readOnly: true, timeout: 5000 })
  try {
    await backup(source, snapshot)
  } finally {
    source.close()
  }

  const copy = new DatabaseSync(snapshot)
  try {
    copy.exec('PRAGMA journal_mode = DELETE')
    if (copy.prepare('PRAGMA quick_check').get().quick_check !== 'ok') {
      throw new Error('SQLite backup failed its integrity check')
    }
  } finally {
    copy.close()
  }
  await pipeline(createReadStream(snapshot), process.stdout)
} finally {
  await unlink(snapshot).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  await rmdir(folder)
}
