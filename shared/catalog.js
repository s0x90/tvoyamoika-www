const field = (key, label, max, options) => ({ key, label, max, ...options })

export const maxCatalogPosition = 9999

export const invalidCoordinatesMessage = 'Введите широту и долготу в формате 54.123456, 55.123456.'

export function parseCoordinates(value) {
  if (typeof value !== 'string') return null
  const match = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(value.trim())
  if (!match) return null
  const latitude = Number(match[1])
  const longitude = Number(match[2])
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null
}

export const catalog = {
  locations: {
    tab: 'Адреса',
    title: 'Адреса моек',
    add: 'Добавить адрес',
    empty: 'Адресов пока нет.',
    fields: [
      field('title', 'Название', 100, { required: true }),
      field('city', 'Населённый пункт', 100, { required: true }),
      field('address', 'Адрес или ориентир', 180, { required: true }),
      field('coordinates', 'Координаты', 50, { hint: 'Широта, долгота. Например: 54.123456, 55.123456' }),
      field('hours', 'Часы работы', 120),
    ],
  },
  programs: {
    tab: 'Программы',
    title: 'Программы мойки',
    add: 'Добавить программу',
    empty: 'Программ пока нет.',
    fields: [
      field('title', 'Название', 100, { required: true }),
      field('description', 'Описание', 400, { required: true, multiline: true }),
      field('tariff', 'Тариф', 100),
      field('icon', 'Значок программы', 12, {
        options: [
          { title: 'Капля', value: 'drop' },
          { title: 'Пена', value: 'foam' },
          { title: 'Струя воды', value: 'pressure' },
          { title: 'Финальное ополаскивание', value: 'osmosis' },
          { title: 'Сушка', value: 'drying' },
        ],
      }),
    ],
  },
}
