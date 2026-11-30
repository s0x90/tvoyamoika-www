import { makeApp } from './app.js'

const { app, close } = makeApp({
  dbPath: process.env.DB_PATH,
  user: process.env.ADMIN_USER || 'admin',
  password: process.env.ADMIN_PASSWORD,
  secureCookies: process.env.SECURE_COOKIES === 'true',
  trustedProxyAddresses: process.env.TRUSTED_PROXY_ADDRESSES,
})
const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || 8086)
export const server = app.listen(port, host, () => console.log(`Твоя Мойка listening on http://${host}:${server.address().port}`))

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(close))
}
