import { parseCoordinates } from '../shared/catalog.js'

export const yandexMapsOrigin = 'https://yandex.ru'

const widgetPath = '/map-widget/v1/'
const mapsPath = '/maps/'
const maxWidgetUrlLength = 2048
const selectedWidgetZoom = 16
const decimal = (value) => value.toFixed(12).replace(/\.?0+$/, '')
const marker = ({ longitude, latitude }) => `${decimal(longitude)},${decimal(latitude)}`

export function locationMapUrl({ city, address, coordinates }) {
  const url = new URL(mapsPath, yandexMapsOrigin)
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

export function locationMapEmbedUrl(location) {
  const url = new URL(locationMapUrl(location))
  url.pathname = widgetPath
  if (url.searchParams.has('text')) url.searchParams.set('mode', 'search')
  else {
    url.searchParams.set('z', String(selectedWidgetZoom))
    url.searchParams.set('l', 'map')
  }
  url.searchParams.set('scroll', 'false')
  return url.href
}

function mercatorY(latitude) {
  const radians = Math.min(85.051129, Math.max(-85.051129, latitude)) * Math.PI / 180
  return Math.asinh(Math.tan(radians))
}

function longitudeBounds(points) {
  const longitudes = points.map(({ longitude }) => longitude).sort((a, b) => a - b)
  let west = longitudes[0]
  let east = longitudes.at(-1)
  let largestGap = west + 360 - east
  // The smallest covering arc is the complement of the largest gap between pins.
  for (let index = 1; index < longitudes.length; index++) {
    const gap = longitudes[index] - longitudes[index - 1]
    if (gap > largestGap) {
      largestGap = gap
      west = longitudes[index]
      east = longitudes[index - 1] + 360
    }
  }
  return { west, east }
}

export function locationsMapEmbedUrl(locations) {
  const url = new URL(widgetPath, yandexMapsOrigin)
  url.search = 'll=&z=&l=map&pt=&scroll=false'
  let urlLength = url.href.length
  const markers = new Map()
  for (const { coordinates } of locations) {
    const point = parseCoordinates(coordinates)
    if (!point) continue
    const pin = marker(point)
    if (markers.has(pin)) continue
    // URLSearchParams encodes the comma and the tilde separating pins.
    urlLength += encodeURIComponent(pin).length + (markers.size ? '%7E'.length : 0)
    if (urlLength > maxWidgetUrlLength) return null
    markers.set(pin, point)
  }
  if (!markers.size) return null

  const points = [...markers.values()]
  const { west, east } = longitudeBounds(points)
  let south = Infinity
  let north = -Infinity
  for (const { latitude } of points) {
    const y = mercatorY(latitude)
    south = Math.min(south, y)
    north = Math.max(north, y)
  }
  const midpoint = (west + east) / 2
  const longitude = midpoint > 180 ? midpoint - 360 : midpoint
  const latitude = Math.atan(Math.sinh((north + south) / 2)) * 180 / Math.PI
  const worldSpan = Math.max((east - west) / 360, (north - south) / (2 * Math.PI))
  // Fit the markers into 210 CSS pixels, with room for controls on narrow screens.
  const zoom = Math.max(0, Math.min(16, Math.floor(Math.log2(210 / (256 * worldSpan)))))

  url.searchParams.set('ll', marker({ longitude, latitude }))
  url.searchParams.set('z', String(zoom))
  url.searchParams.set('pt', [...markers.keys()].join('~'))
  // Every location still has its individual map link if the aggregate URL is too long.
  return url.href.length <= maxWidgetUrlLength ? url.href : null
}

export function heroMapOverview(embedUrl) {
  if (!embedUrl) return null
  const url = new URL(embedUrl)
  const zoom = Math.min(Number(url.searchParams.get('z')), selectedWidgetZoom - 1)
  url.searchParams.set('z', String(zoom))
  const src = url.href
  url.pathname = mapsPath
  url.searchParams.delete('scroll')
  return { src, href: url.href }
}
