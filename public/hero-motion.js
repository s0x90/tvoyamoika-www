import { connectHeroMap } from './hero-map.js?v=2'
import { loadHeroClip } from './hero-clip.js?v=1'

const stage = document.querySelector('[data-hero-stage]')
const poster = stage.querySelector('picture img')
const video = stage.querySelector('[data-hero-video]')
const stopButton = stage.querySelector('[data-hero-stop]')
const progress = stage.querySelector('[data-hero-progress]')
const locationsLink = stage.querySelector('[data-hero-locations]')
const addresses = stage.querySelector('[data-hero-addresses]')
const map = stage.querySelector('[data-hero-map]')
const showMap = connectHeroMap(stage, addresses)
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const desktopPointer = matchMedia('(hover: hover) and (pointer: fine)')
const connection = navigator.connection
const playbackDeadline = 8000
const minimumUhdWidth = 3200
// Chromium reports at most 10 Mbps. The 4K encode peaks at 5.2 Mbps.
const minimumUhdDownlink = 10
// Touching the viewport edge can register as intersecting with zero visible area.
const minimumVisibleRatio = 0.0001
// Allow for media timestamp rounding without accepting the opening frame.
const heldFrameTolerance = 0.05

let inView = false
let hasMediaArea = false
let paintedPoster
let autoStarted = false
let playbackFinished = false
let heldFrame
let mapPosition
let attempt

const motionAllowed = () => !reducedMotion.matches && !connection?.saveData &&
  !['2g', 'slow-2g'].includes(connection?.effectiveType)
const visible = () => inView && hasMediaArea && !document.hidden
// A completed image request with no intrinsic width has failed.
const posterReady = () => poster.complete &&
  (!poster.naturalWidth || (paintedPoster && paintedPoster === poster.currentSrc))

function updateControls() {
  const focused = document.activeElement
  const presented = video.hasAttribute('data-presented')
  // The container query reports fit so focus can move before either panel is hidden.
  const panelsFit = Boolean(addresses &&
    getComputedStyle(addresses).getPropertyValue('--hero-addresses-fit').trim() !== '0')
  const showAddresses = panelsFit && playbackFinished
  const hideStop = !hasMediaArea || playbackFinished || video.ended || !(presented || (attempt && panelsFit))
  const actionLabel = presented ? stopButton.dataset.stopLabel : stopButton.dataset.locationsLabel
  if (stopButton.getAttribute('aria-label') !== actionLabel) stopButton.setAttribute('aria-label', actionLabel)
  progress.hidden = !hasMediaArea || !attempt?.download
  const addressToFocus = showAddresses && (focused === locationsLink || (hideStop && focused === stopButton))
    ? addresses.querySelector('a')
    : null
  const returnFocusFromPanels = !showAddresses &&
    (addresses?.contains(focused) || map?.contains(focused))
  if (showAddresses) addresses.hidden = false
  addressToFocus?.focus({ preventScroll: true })
  locationsLink.toggleAttribute('data-addresses-visible', showAddresses)
  if (returnFocusFromPanels || (!showAddresses && hideStop && focused === stopButton)) {
    locationsLink.focus({ preventScroll: true })
  }
  if (!showAddresses && addresses) addresses.hidden = true
  showMap?.(showAddresses)
  stopButton.hidden = hideStop
  const previousMapPosition = mapPosition
  mapPosition = showAddresses && map ? getComputedStyle(map).position : undefined
  const focusedMapMoved = previousMapPosition && mapPosition && previousMapPosition !== mapPosition &&
    map.contains(focused)
  const scrollTarget = returnFocusFromPanels ? locationsLink : addressToFocus ?? (focusedMapMoved ? focused : null)
  scrollTarget?.scrollIntoView({ block: 'nearest' })
}

function stop({ interrupted = false } = {}) {
  if (!attempt || video.ended) return
  if (interrupted && !playbackFinished && !video.hasAttribute('data-presented')) autoStarted = false
  const { deadline, download } = attempt
  attempt = undefined
  clearTimeout(deadline)
  download?.abort()
  showPoster()
}

function showPoster() {
  video.pause()
  video.removeAttribute('data-presented')
  updateControls()
  const source = video.getAttribute('src')
  if (source) {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(source)
  }
}

function loseHeldFrame() {
  clearTimeout(heldFrame.deadline)
  heldFrame = undefined
  showPoster()
}

function restoreHeldFrame() {
  if (!heldFrame) return
  const isVisible = visible()
  const frameReady = !video.seeking && video.currentTime > 0 &&
    Math.abs(video.currentTime - heldFrame.time) <= heldFrameTolerance &&
    video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
  if (frameReady && heldFrame.restoreState === 'pending') heldFrame.restoreState = 'settled'
  if (!isVisible && heldFrame.restoreState === 'settled') heldFrame.restoreState = undefined
  video.toggleAttribute('data-presented', frameReady)
  if (frameReady || !isVisible) {
    clearDeadline(heldFrame)
    return
  }
  // WebKit can reset a paused clip to its opening frame after it leaves the viewport.
  heldFrame.deadline ??= setTimeout(loseHeldFrame, playbackDeadline)
  if (video.seeking || heldFrame.restoreState ||
      video.readyState < HTMLMediaElement.HAVE_METADATA) return
  heldFrame.restoreState = 'pending'
  try {
    video.currentTime = heldFrame.time
  } catch {
    loseHeldFrame()
  }
}

function armDeadline(current) {
  current.deadline ??= setTimeout(() => {
    if (attempt === current) stop()
  }, playbackDeadline)
}

function clearDeadline(current) {
  clearTimeout(current.deadline)
  current.deadline = undefined
}

function finishPlayback() {
  if (playbackFinished) return
  if (attempt) clearDeadline(attempt)
  attempt = undefined
  playbackFinished = true
  video.pause()
  if (!video.ended) heldFrame = { time: video.currentTime }
  if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) video.setAttribute('data-presented', '')
  updateControls()
}

function requestPlayback(current) {
  armDeadline(current)
  video.play().catch((error) => {
    if (attempt === current && !current.pausedForVisibility && error.name === 'NotAllowedError') stop()
  })
}

function selectVideoSource() {
  const { wideSrc, uhdSrc } = video.dataset
  if (desktopPointer.matches && video.clientWidth * window.devicePixelRatio >= minimumUhdWidth &&
      connection?.effectiveType === '4g' && connection.downlink >= minimumUhdDownlink) return uhdSrc
  return wideSrc
}

async function start() {
  const current = { pausedForVisibility: false, download: new AbortController() }
  attempt = current
  progress.removeAttribute('value')
  updateControls()
  try {
    const { clip, discard } = await loadHeroClip(selectVideoSource(), current.download, progress)
    current.clip = clip
    current.discardClip = discard
  } catch {
    if (attempt === current) stop()
    return
  }
  if (attempt !== current) return
  current.download = undefined
  if (playbackFinished) attempt = undefined
  updateControls()
  updatePlayback()
}

function prepareVideo(current) {
  video.muted = true
  armDeadline(current)
  video.src = URL.createObjectURL(current.clip)
  current.clip = undefined
}

function updatePlayback() {
  if (heldFrame) {
    restoreHeldFrame()
    return
  }
  if (video.ended) return
  if (!motionAllowed()) {
    stop({ interrupted: true })
    return
  }
  // An early click reveals the locations and lets the download fill the cache.
  if (playbackFinished) return
  if (attempt) {
    if (!visible()) {
      if (!video.hasAttribute('data-presented')) {
        stop({ interrupted: true })
      } else {
        attempt.pausedForVisibility = true
        clearDeadline(attempt)
        video.pause()
      }
    } else if (attempt.clip) {
      prepareVideo(attempt)
    } else if (attempt.pausedForVisibility) {
      attempt.pausedForVisibility = false
      requestPlayback(attempt)
    }
    return
  }
  if (!autoStarted && posterReady() && visible()) {
    autoStarted = true
    start()
  }
}

async function preparePoster() {
  const source = poster.currentSrc
  if (!source || !poster.naturalWidth) return
  try {
    await poster.decode()
  } catch {
    // Let the browser paint the loaded image if its explicit decode was interrupted.
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (source !== poster.currentSrc || !poster.complete || !poster.naturalWidth) return
    paintedPoster = source
    updatePlayback()
  }))
}

video.addEventListener('loadedmetadata', () => {
  restoreHeldFrame()
  if (attempt && visible() && motionAllowed()) requestPlayback(attempt)
})
video.addEventListener('playing', () => {
  if (attempt && video.hasAttribute('data-presented')) clearDeadline(attempt)
})
video.addEventListener('timeupdate', () => {
  restoreHeldFrame()
  if (!attempt || !visible() || video.paused || video.currentTime === 0 ||
      video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.hasAttribute('data-presented')) return
  video.setAttribute('data-presented', '')
  updateControls()
  if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) clearDeadline(attempt)
})
for (const event of ['seeking', 'seeked', 'loadeddata', 'emptied']) {
  video.addEventListener(event, restoreHeldFrame)
}
video.addEventListener('waiting', () => {
  if (attempt && !video.paused) armDeadline(attempt)
})
video.addEventListener('ended', () => {
  if (video.ended) finishPlayback()
})
video.addEventListener('error', () => {
  if (!video.error) return
  if (attempt && [MediaError.MEDIA_ERR_DECODE, MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED].includes(video.error.code)) {
    attempt.discardClip?.()
  }
  if (heldFrame) loseHeldFrame()
  else stop()
})
stopButton.addEventListener('click', () => {
  if (video.hasAttribute('data-presented')) {
    finishPlayback()
    return
  }
  playbackFinished = true
  if (attempt?.download) updateControls()
  else stop()
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && visible() && video.hasAttribute('data-presented')) stop()
})

poster.addEventListener('load', preparePoster)
poster.addEventListener('error', updatePlayback)
if (poster.complete) preparePoster()
document.addEventListener('visibilitychange', updatePlayback)
reducedMotion.addEventListener('change', updatePlayback)
connection?.addEventListener('change', updatePlayback)
new IntersectionObserver((entries) => {
  const entry = entries[entries.length - 1]
  inView = entry.intersectionRatio >= minimumVisibleRatio
  updatePlayback()
}, { threshold: minimumVisibleRatio }).observe(video)
new ResizeObserver(([entry]) => {
  const { width, height } = entry.contentRect
  hasMediaArea = width > 0 && height > 0
  updateControls()
  updatePlayback()
}).observe(video)
updatePlayback()
