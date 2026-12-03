const stage = document.querySelector('[data-hero-stage]')
const poster = stage.querySelector('picture img')
const video = stage.querySelector('[data-hero-video]')
const stopButton = stage.querySelector('[data-hero-stop]')
const locationsLink = stage.querySelector('[data-hero-locations]')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const desktopPointer = matchMedia('(hover: hover) and (pointer: fine)')
const connection = navigator.connection
const nativeAutoplayDelay = 500
const playbackDeadline = 8000

let inView = false
let hasMediaArea = false
let paintedPoster
let autoStarted = false
let attempt

const motionAllowed = () => !reducedMotion.matches && !connection?.saveData &&
  !['2g', 'slow-2g'].includes(connection?.effectiveType)
const visible = () => inView && hasMediaArea && !document.hidden
// A completed image request with no intrinsic width has failed.
const posterReady = () => poster.complete &&
  (!poster.naturalWidth || (paintedPoster && paintedPoster === poster.currentSrc))

function updateStopButton() {
  const hidden = !hasMediaArea || !video.hasAttribute('data-presented')
  if (hidden && document.activeElement === stopButton) locationsLink.focus({ preventScroll: true })
  stopButton.hidden = hidden
}

function stop({ interrupted = false } = {}) {
  if (!attempt) return
  if (interrupted && !video.hasAttribute('data-presented')) autoStarted = false
  const { deadline, autoplayRetry } = attempt
  attempt = undefined
  clearTimeout(deadline)
  clearTimeout(autoplayRetry)
  video.pause()
  video.removeAttribute('data-presented')
  updateStopButton()
  video.removeAttribute('src')
  video.removeAttribute('poster')
  video.load()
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

function requestPlayback(current) {
  armDeadline(current)
  video.play().catch(() => {
    // The media error event or playback deadline handles a failed start.
  })
}

function start() {
  const current = { pausedForVisibility: false }
  attempt = current
  video.muted = true
  if (poster.naturalWidth) video.poster = poster.currentSrc
  const compact = !desktopPointer.matches || video.clientWidth <= 720 || connection?.effectiveType === '3g'
  armDeadline(current)
  video.src = compact ? video.dataset.compactSrc : video.dataset.wideSrc
}

function updatePlayback() {
  if (!motionAllowed()) {
    stop({ interrupted: true })
    return
  }
  if (attempt) {
    if (!visible()) {
      if (!video.hasAttribute('data-presented')) {
        stop({ interrupted: true })
      } else {
        attempt.pausedForVisibility = true
        clearDeadline(attempt)
        video.pause()
      }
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
  const current = attempt
  if (!current) return
  current.autoplayRetry = setTimeout(() => {
    if (attempt === current && visible() && video.paused && !video.hasAttribute('data-presented')) {
      requestPlayback(current)
    }
  }, nativeAutoplayDelay)
})
video.addEventListener('playing', () => {
  if (attempt && video.hasAttribute('data-presented')) clearDeadline(attempt)
})
video.addEventListener('timeupdate', () => {
  if (!attempt || !visible() || video.paused || video.currentTime === 0 ||
      video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.hasAttribute('data-presented')) return
  video.setAttribute('data-presented', '')
  clearTimeout(attempt.autoplayRetry)
  updateStopButton()
  if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) clearDeadline(attempt)
})
video.addEventListener('waiting', () => {
  if (attempt && !video.paused) armDeadline(attempt)
})
video.addEventListener('error', () => {
  if (video.error) stop()
})
stopButton.addEventListener('click', () => stop())
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && visible()) stop()
})

poster.addEventListener('load', preparePoster)
poster.addEventListener('error', updatePlayback)
if (poster.complete) preparePoster()
document.addEventListener('visibilitychange', updatePlayback)
reducedMotion.addEventListener('change', updatePlayback)
connection?.addEventListener('change', updatePlayback)
new IntersectionObserver(([entry]) => {
  inView = entry.isIntersecting
  updatePlayback()
}).observe(video)
new ResizeObserver(([entry]) => {
  const { width, height } = entry.contentRect
  hasMediaArea = width > 0 && height > 0
  updateStopButton()
  updatePlayback()
}).observe(video)
updatePlayback()
