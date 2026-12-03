const field = (key, label, max, options) => ({ key, label, max, ...options })

export const maxCatalogPosition = 9999

export const catalog = {
  locations: {
    tab: 'Адреса',
    title: 'Адреса моек',
    add: 'Добавить адрес',
    empty: 'Адресов пока нет.',
    fields: [
      field('title', 'Название', 100, { required: true }),
      field('city', 'Город', 100, { required: true }),
      field('address', 'Улица и номер дома', 180, { required: true }),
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
