import { constants, accessSync, readFileSync, statSync } from 'node:fs'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { adminPasswordMaxLength, adminPasswordMinLength, adminUserMaxLength } from '../shared/admin-contract.js'
import { brand, colors } from '../shared/brand.js'
import { company } from '../shared/company.js'
import { adminApi } from './admin.js'
import { openContent } from './content.js'
import { heroMapOverview, locationMapEmbedUrl, locationMapUrl, locationsMapEmbedUrl, yandexMapsOrigin } from './yandex-maps.js'

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url))
const paletteCSS = ':root{' + Object.entries(colors).map(([key, value]) => `--wash-${key}:${value}`).join(';') + '}'
const basePolicy = "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:"
const companyDetailFields = company.fields.filter(({ key }) => key !== 'name')

function proxyAddresses(value) {
  if (!value.trim()) return false
  const addresses = value.split(',').map((address) => address.trim())
  for (const address of addresses) {
    const [host, prefix, extra] = address.split('/')
    const family = isIP(host)
    if (!family || extra !== undefined ||
        (prefix !== undefined && (!/^\d+$/.test(prefix) || Number(prefix) < 1 || Number(prefix) > (family === 4 ? 32 : 128)))) {
      throw new Error('TRUSTED_PROXY_ADDRESSES must contain only IP addresses or CIDR ranges with a nonzero prefix')
    }
  }
  return addresses
}

function checkAdminBuild(adminDir) {
  const manifest = JSON.parse(readFileSync(join(adminDir, '.vite/manifest.json'), 'utf8'))
  const entry = manifest['index.html']
  if (!entry?.file || !entry.css?.length) throw new Error('Admin asset manifest has no entry or stylesheet')
  for (const file of ['index.html', entry.file, ...entry.css, ...(entry.assets ?? [])]) {
    const filename = join(adminDir, file)
    if (!statSync(filename).isFile()) throw new Error('Expected an admin asset file')
    accessSync(filename, constants.R_OK)
  }
}

export function makeApp({
  dbPath = 'data/content.sqlite',
  user: configuredUser = 'admin',
  password,
  secureCookies = false,
  trustedProxyAddresses = '',
  adminDir = path('../dist/admin/'),
  logger = console,
} = {}) {
  const user = configuredUser.trim()
  if (!user.length || user.length > adminUserMaxLength || /[\r\n]/.test(user)) {
    throw new Error(`ADMIN_USER must be between 1 and ${adminUserMaxLength} characters on one line`)
  }
  if (password && (password.length < adminPasswordMinLength || password.length > adminPasswordMaxLength || /[\r\n]/.test(password))) {
    throw new Error(`ADMIN_PASSWORD must be between ${adminPasswordMinLength} and ${adminPasswordMaxLength} characters on one line`)
  }
  const app = express()
  app.set('trust proxy', proxyAddresses(trustedProxyAddresses))
  const content = openContent(dbPath)
  app.disable('x-powered-by')
  app.set('views', path('./views/'))
  app.set('view engine', 'ejs')
  app.locals.brand = brand
  app.locals.themeColor = colors.secondary

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': basePolicy,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    })
    next()
  })

  const checks = [
    ['catalog', content.ready],
    ['admin assets', () => checkAdminBuild(adminDir)],
  ]
  let previousFailure
  app.get('/healthz', (_req, res) => {
    res.set('Cache-Control', 'no-store')
    for (const [component, check] of checks) {
      try {
        check()
      } catch (error) {
        const code = error.code ?? error.name
        const failure = component + ': ' + code
        if (failure !== previousFailure) logger.error('Readiness check failed', { component, code })
        previousFailure = failure
        return res.status(503).json({ status: 'unavailable' })
      }
    }
    previousFailure = undefined
    res.json({ status: 'ok' })
  })
  app.get('/brand.css', (_req, res) => res.type('css').send(paletteCSS))
  app.use('/static', express.static(path('../public/'), {
    maxAge: '1h',
    setHeaders(res, filename) {
      if (/\/media\/hero-[\w-]+\.[a-f0-9]{12}\.(webp|mp4)$/.test(filename)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      }
    },
  }))
  app.use('/admin', (_req, res, next) => {
    res.set('Content-Security-Policy', basePolicy + "; style-src 'self' 'unsafe-inline'")
    next()
  })
  app.use('/admin/api', adminApi(content, { user, password, secureCookies }))
  app.use('/admin/assets', express.static(join(adminDir, 'assets'), { immutable: true, maxAge: '1y' }))
  app.get('/admin', (_req, res) => res.set('Cache-Control', 'no-store').sendFile(join(adminDir, 'index.html')))

  app.get('/', (_req, res) => {
    const locations = content.list('locations', true)
    const companyInfo = content.company()
    const companyDetails = companyDetailFields.filter(({ key }) => companyInfo[key])
    const mapEmbedUrl = locationsMapEmbedUrl(locations)
    const mapPolicy = locations.length ? '; frame-src ' + yandexMapsOrigin : ''
    res.set('Content-Security-Policy', basePolicy + "; media-src 'self' blob:" + mapPolicy)
    res.set('Cache-Control', 'no-cache').render('home', {
      companyInfo,
      companyDetails,
      programs: content.list('programs', true),
      locations,
      locationMapEmbedUrl,
      locationMapUrl,
      mapEmbedUrl,
      heroMap: heroMapOverview(mapEmbedUrl),
    })
  })

  app.use((_req, res) => res.status(404).render('error', { heading: 'Страница не найдена' }))
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error)
    console.error(error)
    res.status(500).render('error', { heading: 'Не удалось загрузить страницу' })
  })

  return { app, close: content.close }
}
