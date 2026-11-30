import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const credentials = { username: 'test-admin', password: 'password used only by local tests' }

export const location = {
  title: 'Проверка публикации',
  city: 'Екатеринбург',
  address: 'Тестовая улица, 17',
  hours: '08:00–20:00',
  position: 10,
  published: false,
}

export async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'tvoyamoika-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}
