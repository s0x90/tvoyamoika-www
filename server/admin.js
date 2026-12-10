import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import { adminRequestHeader, idempotencyHeader } from '../shared/admin-contract.js'
import { catalog } from '../shared/catalog.js'
import { company } from '../shared/company.js'
import { readCompanySubmission, readSubmission } from './content.js'

const cookieName = 'tvoyamoika_admin'
const sessionLifetime = 8 * 60 * 60 * 1000
const sessionLimit = 1024
const digest = (value) => createHash('sha256').update(value).digest()
const failure = (res, status, message) => res.status(status).json({ message })
const sessionCookie = new RegExp('(?:^|;\\s*)' + cookieName + '=([0-9a-f]{64})(?:;|$)')
const readToken = (req) => req.get('cookie')?.match(sessionCookie)?.[1]
const createKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const requestErrors = {
  400: 'Некорректные данные запроса.',
  413: 'Данные запроса слишком велики.',
  415: 'Неподдерживаемый формат или кодировка запроса.',
}

export function adminApi(content, { user, password, secureCookies }) {
  const router = express.Router()
  const sessions = new Map()
  const parseJson = express.json({ limit: '8kb' })
  const passwordDigest = password ? digest(password) : null
  const cookie = { httpOnly: true, sameSite: 'strict', secure: secureCookies, path: '/admin' }

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    // A cross-origin browser cannot add this header without a successful CORS preflight.
    if (req.get(adminRequestHeader) !== '1') return failure(res, 403, 'Запрос отклонён.')
    next()
  })

  const signInLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    // Express deliberately ignores forwarded headers from untrusted peers.
    validate: { xForwardedForHeader: false, forwardedHeader: false },
    handler: (_req, res) => failure(res, 429, 'Слишком много попыток. Попробуйте позже.'),
  })

  router.post('/session', signInLimit, parseJson, (req, res) => {
    if (!passwordDigest) return failure(res, 503, 'Вход не настроен. Задайте пароль администратора.')
    const { username, password: supplied } = req.body ?? {}
    const validPassword = typeof supplied === 'string' && timingSafeEqual(digest(supplied), passwordDigest)
    if (username !== user || !validPassword) {
      return failure(res, 401, 'Неверный логин или пароль.')
    }

    const now = performance.now()
    sessions.delete(readToken(req))
    for (const [token, expiry] of sessions) {
      if (expiry <= now) sessions.delete(token)
    }
    if (sessions.size >= sessionLimit) sessions.delete(sessions.keys().next().value)

    const token = randomBytes(32).toString('hex')
    sessions.set(token, now + sessionLifetime)
    res.cookie(cookieName, token, { ...cookie, maxAge: sessionLifetime }).json({ user })
  })

  function activeToken(req) {
    const token = readToken(req)
    if ((sessions.get(token) ?? 0) > performance.now()) return token
    sessions.delete(token)
    return null
  }

  router.get('/session', (req, res) => res.json({ user: activeToken(req) ? user : null }))
  router.use((req, res, next) => {
    const token = activeToken(req)
    if (!token) return failure(res, 401, 'Войдите в панель управления.')
    req.adminToken = token
    next()
  })

  router.delete('/session', (req, res) => {
    sessions.delete(req.adminToken)
    res.clearCookie(cookieName, cookie).status(204).end()
  })

  router.get(company.endpoint, (_req, res) => res.json(content.company()))
  router.put(company.endpoint, parseJson, (req, res) => {
    const submission = readCompanySubmission(req.body)
    if (!submission) return failure(res, 400, 'Проверьте поля формы.')
    const saved = content.updateCompany(submission)
    if (!saved) return failure(res, 409, 'Реквизиты уже изменились. Загрузите сохранённые реквизиты перед повторным сохранением.')
    res.json(saved)
  })

  router.param('collection', (_req, res, next, collection) => {
    if (!Object.hasOwn(catalog, collection)) return failure(res, 404, 'Раздел не найден.')
    next()
  })

  router.get('/content/:collection', (req, res) => {
    res.json(content.list(req.params.collection))
  })
  router.post('/content/:collection', parseJson, (req, res) => {
    const { collection } = req.params
    const submission = readSubmission(collection, req.body, false)
    if (!submission) return failure(res, 400, 'Проверьте поля формы.')
    const key = req.get(idempotencyHeader)
    if (!key || !createKeyPattern.test(key)) {
      return failure(res, 400, 'Обновите страницу и повторите добавление записи.')
    }
    const { entry, created } = content.create(collection, submission, key.toLowerCase())
    if (!entry) return failure(res, 409, 'Запись уже добавлена. Закройте форму и откройте запись в списке.')
    res.status(created ? 201 : 200).json(entry)
  })
  router.put('/content/:collection/:id', parseJson, (req, res) => {
    const { collection } = req.params
    const id = Number(req.params.id)
    if (!Number.isSafeInteger(id) || id < 1) return failure(res, 404, 'Запись не найдена.')
    const submission = readSubmission(collection, req.body, true)
    if (!submission) return failure(res, 400, 'Проверьте поля формы.')
    const { entry, exists } = content.update(collection, id, submission)
    if (!exists) return failure(res, 404, 'Запись не найдена.')
    if (!entry) return failure(res, 409, 'Запись уже изменилась. Закройте форму и откройте её заново.')
    res.json(entry)
  })

  router.use((_req, res) => failure(res, 404, 'Страница не найдена.'))
  router.use((error, _req, res, next) => {
    if (res.headersSent) return next(error)
    if (res.destroyed) return
    if (Object.hasOwn(requestErrors, error.status)) return failure(res, error.status, requestErrors[error.status])
    console.error(error)
    failure(res, 500, 'Ошибка сервера. Попробуйте позже.')
  })
  return router
}
