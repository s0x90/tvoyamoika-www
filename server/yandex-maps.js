import { parseCoordinates } from '../shared/catalog.js'

export const yandexMapsOrigin = 'https://yandex.ru'

const marker = ({ longitude, latitude }) => `${longitude},${latitude}`

export function locationMapUrl({ city, address, coordinates }) {
  const url = new URL('/maps/', yandexMapsOrigin)
  const point = parseCoordinates(coordinates)
  if (point) {
    url.searchParams.set('pt', marker(point))
    url.searchParams.set('ll', marker(point))
    url.searchParams.set('z', '17')
  } else {
    url.searchParams.set('text', `${city}, ${address}`)
  }
  return url.href
}

function mercatorY(latitude) {
  const radians = Math.min(85.051129, Math.max(-85.051129, latitude)) * Math.PI / 180
  return Math.asinh(Math.tan(radians))
}

export function locationsMapEmbedUrl(locations) {
  const points = locations.map(({ coordinates }) => parseCoordinates(coordinates)).filter(Boolean)
  if (!points.length) return null

  const longitudes = points.map(({ longitude }) => longitude)
  const latitudes = points.map(({ latitude }) => mercatorY(latitude))
  const west = Math.min(...longitudes)
  const east = Math.max(...longitudes)
  const south = Math.min(...latitudes)
  const north = Math.max(...latitudes)
  const longitude = (west + east) / 2
  const latitude = Math.atan(Math.sinh((north + south) / 2)) * 180 / Math.PI
  const worldSpan = Math.max((east - west) / 360, (north - south) / (2 * Math.PI))
  // Fit the markers into 210 CSS pixels, with room for controls on narrow screens.
  const zoom = Math.max(0, Math.min(16, Math.floor(Math.log2(210 / (256 * worldSpan)))))

  const url = new URL('/map-widget/v1/', yandexMapsOrigin)
  url.searchParams.set('ll', marker({ longitude, latitude }))
  url.searchParams.set('z', String(zoom))
  url.searchParams.set('l', 'map')
  url.searchParams.set('pt', points.map(marker).join('~'))
  return url.href
}
