export const company = {
  endpoint: '/company',
  tab: 'Реквизиты',
  title: 'Реквизиты компании',
  fields: [
    { key: 'name', label: 'Название компании', max: 180 },
    {
      key: 'inn', label: 'ИНН', inputMode: 'numeric',
      pattern: /^(?:[0-9]{10}|[0-9]{12})$/,
      formatMessage: 'Введите 10 или 12 цифр.',
    },
    {
      key: 'kpp', label: 'КПП',
      pattern: /^[0-9]{4}[0-9A-Z]{2}[0-9]{3}$/,
      formatMessage: 'Введите 9 знаков. На 5-й и 6-й позициях допустимы цифры и заглавные латинские буквы. На остальных позициях укажите цифры.',
    },
    {
      key: 'ogrn', label: 'ОГРН / ОГРНИП', inputMode: 'numeric',
      pattern: /^(?:[0-9]{13}|[0-9]{15})$/,
      formatMessage: 'Введите 13 или 15 цифр.',
    },
    { key: 'address', label: 'Юридический адрес', max: 320, multiline: true },
  ],
}

export function readCompanyField({ max, pattern, formatMessage }, input) {
  // In Unicode mode a paired surrogate is one code point outside this range.
  if (typeof input !== 'string' || /[\uD800-\uDFFF]/u.test(input)) return { error: 'Введите корректный текст.' }
  const value = input.trim()
  if (max !== undefined && value.length > max) return { error: `Допустимо не более ${max} символов.` }
  if (value && pattern && !pattern.test(value)) return { error: formatMessage }
  return { value }
}

export function needsCompanyName(values) {
  return !values.name.trim() && company.fields.some(({ key }) => values[key].trim())
}
