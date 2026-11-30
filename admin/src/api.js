import { adminRequestHeader, idempotencyHeader } from '../../shared/admin-contract.js'

const requestTimeout = 15_000

export async function adminRequest(path, { method = 'GET', body, createKey } = {}) {
  const headers = { [adminRequestHeader]: '1' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (createKey) headers[idempotencyHeader] = createKey
  const payload = body === undefined ? undefined : JSON.stringify(body)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), requestTimeout)
  try {
    const response = await fetch('/admin/api' + path, {
      method,
      credentials: 'same-origin',
      headers,
      body: payload,
      signal: controller.signal,
    })

    if (response.status === 204) return null
    const result = await response.json().catch((error) => {
      if (error instanceof SyntaxError) return null
      throw error
    })
    if (!response.ok || result === null) {
      const error = new Error(result?.message || 'Не удалось выполнить запрос.')
      error.status = response.status
      throw error
    }
    return result
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Сервер не ответил вовремя. Повторите попытку.')
    if (error instanceof TypeError) throw new Error('Не удалось связаться с сервером. Проверьте подключение.')
    throw error
  } finally {
    clearTimeout(timer)
  }
}
