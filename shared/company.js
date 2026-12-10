export const company = {
  endpoint: '/company',
  tab: 'Реквизиты',
  title: 'Реквизиты компании',
  fields: [
    { key: 'name', label: 'Название компании', max: 180 },
    { key: 'inn', label: 'ИНН', max: 12, inputMode: 'numeric' },
    { key: 'kpp', label: 'КПП', max: 9 },
    { key: 'ogrn', label: 'ОГРН / ОГРНИП', max: 15, inputMode: 'numeric' },
    { key: 'address', label: 'Юридический адрес', max: 320, multiline: true },
  ],
}

export function needsCompanyName(values) {
  return !values.name.trim() && company.fields.some(({ key }) => values[key].trim())
}
