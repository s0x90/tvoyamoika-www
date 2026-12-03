// Paste into the browser console on /admin after signing in. The import creates drafts.
(async () => {
  if (window.location.pathname.replace(/\/$/, '') !== '/admin') {
    throw new Error('Войдите в панель управления и откройте /admin.')
  }

  // Keep the create keys stable so an interrupted import can be retried.
  const locations = [
    ['Мармылево', 'Автодорога 80Н-490', '54.740482, 55.798394', 'd39ee716-0787-4de9-a067-a5e3a7fe698c'],
    ['Михайловка', 'Рядом с кафе «Алиф»', '54.800238, 55.871543', 'debef8d3-3fa7-4231-8ecc-d243f281bb5f'],
    ['Булгаково', 'Школьная ул., 41', '54.498877, 55.901984', 'fa3e6eee-1865-4e1b-b5bf-2b34fe623338'],
    ['Зубово', 'Автодорога 80К-032', '54.633655, 55.918871', 'a6a592a3-ec65-42d9-8b56-5809392dc945'],
  ]
  const endpoint = '/admin/api/content/locations'
  const headers = { 'X-Tvoyamoika-Admin': '1' }

  async function request(message, options = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    let response
    let data
    try {
      response = await fetch(endpoint, {
        headers,
        redirect: 'error',
        signal: controller.signal,
        ...options,
      })
      if (response.ok) data = await response.json()
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`${message} Сервер не ответил вовремя. Повторите импорт.`, { cause: error })
      }
      if (response) throw new Error(`${message} Неожиданный ответ сервера.`, { cause: error })
      throw new Error(`${message} Проверьте подключение и повторите импорт.`, { cause: error })
    } finally {
      clearTimeout(timer)
    }
    if (response.status === 401) throw new Error(`${message} Войдите в панель управления и повторите импорт.`)
    if (!response.ok) throw new Error(`${message} HTTP ${response.status}.`)
    return { status: response.status, data }
  }

  const { data: existing } = await request('Не удалось загрузить адреса.')
  if (!Array.isArray(existing)) throw new Error('Сервер не вернул список адресов.')
  const normalizeText = (value) => typeof value === 'string'
    ? value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase()
    : undefined
  const pointKey = (value) => typeof value === 'string' ? value.split(',').map(Number).join(',') : undefined

  for (const [index, [city, address, coordinates, key]] of locations.entries()) {
    const expectedPoint = pointKey(coordinates)
    const expectedCity = normalizeText(city)
    const expectedAddress = normalizeText(address)
    const match = existing.find((row) => row.createKey === key) ??
      existing.find((row) => pointKey(row.coordinates) === expectedPoint) ??
      existing.find((row) => normalizeText(row.city) === expectedCity && normalizeText(row.address) === expectedAddress)
    const reportExisting = (row) => {
      if (pointKey(row.coordinates) === expectedPoint) {
        console.info(`${city}: запись уже есть.`)
      } else {
        console.warn(`${city}: проверьте координаты записи «${row.title}» (№${row.id}). Координаты для импорта: ${coordinates}.`)
      }
    }
    if (match) {
      reportExisting(match)
      continue
    }
    const body = {
      title: `Твоя Мойка — ${city}`,
      city,
      address,
      coordinates,
      hours: '',
      position: (index + 1) * 10,
      published: false,
    }
    const { status, data: saved } = await request(`${city}: не удалось подтвердить добавление черновика.`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    })
    if (![200, 201].includes(status) || !Number.isSafeInteger(saved?.id)) {
      throw new Error(`${city}: сервер не подтвердил добавление черновика.`)
    }
    if (status === 200) {
      reportExisting(saved)
      continue
    }
    if (pointKey(saved.coordinates) !== expectedPoint) {
      throw new Error(`${city}: черновик №${saved.id} создан, но сервер не сохранил координаты. Обновите сайт и проверьте черновик.`)
    }
    console.info(`${city}: черновик добавлен.`)
  }
  console.info('Обновите страницу, чтобы проверить и опубликовать адреса.')
})()
