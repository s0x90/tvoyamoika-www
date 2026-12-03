// Paste into the browser console on /admin after signing in. The import creates drafts.
await (async () => {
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
  const response = await fetch(endpoint, { headers })
  if (!response.ok) throw new Error(`Не удалось загрузить адреса (${response.status}).`)
  const existing = await response.json()

  for (const [index, [city, address, coordinates, key]] of locations.entries()) {
    const samePoint = (row) => row.coordinates?.split(',').map(Number).join(',') === coordinates.replace(' ', '')
    if (existing.some((row) => row.createKey === key || samePoint(row) || (row.city === city && row.address === address))) {
      console.info(`${city}: запись уже есть.`)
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
    const saved = await fetch(endpoint, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    })
    if (!saved.ok) throw new Error(`${city}: не удалось добавить черновик (${saved.status}).`)
    console.info(`${city}: черновик добавлен.`)
  }
  console.info('Обновите страницу, чтобы проверить и опубликовать адреса.')
})()
