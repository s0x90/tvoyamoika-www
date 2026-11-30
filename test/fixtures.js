import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeApp } from '../server/app.js'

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
  const path = await mkdtemp(join(tmpdir(), 'tvoyamoika-test-'))
  const disposers = []
  t.after(async () => {
    try {
      for (const dispose of disposers.reverse()) await dispose()
    } finally {
      await rm(path, { recursive: true, force: true })
    }
  })
  return { path, beforeRemoval: (dispose) => disposers.push(dispose) }
}

export async function startTestApp(options = {}) {
  const { app, close } = makeApp({ dbPath: ':memory:', user: credentials.username, password: credentials.password, ...options })
  const server = app.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
  } catch (error) {
    close()
    throw error
  }
  return {
    baseURL: 'http://127.0.0.1:' + server.address().port,
    async stop() {
      try {
        await server[Symbol.asyncDispose]()
      } finally {
        close()
      }
    },
  }
}
