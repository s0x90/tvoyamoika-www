const stage = document.querySelector('[data-hero-stage]')
const poster = stage.querySelector('picture img')
const video = stage.querySelector('[data-hero-video]')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const desktopPointer = matchMedia('(hover: hover) and (pointer: fine)')
const connection = navigator.connection
const nativeAutoplayDelay = 500
const playbackDeadline = 8000

let inView = false
let paintedPoster
let autoStarted = false
let attempt

const motionAllowed = () => !reducedMotion.matches && !connection?.saveData &&
  !['2g', 'slow-2g'].includes(connection?.effectiveType)
const visible = () => inView && !document.hidden

function stop() {
  if (!attempt) return
  const { deadline, autoplayRetry } = attempt
  attempt = undefined
  clearTimeout(deadline)
  clearTimeout(autoplayRetry)
  video.pause()
  video.removeAttribute('data-presented')
  video.removeAttribute('src')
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
  const compact = !desktopPointer.matches || video.clientWidth <= 720 || connection?.effectiveType === '3g'
  armDeadline(current)
  video.src = compact ? video.dataset.compactSrc : video.dataset.wideSrc
  current.autoplayRetry = setTimeout(() => {
    if (attempt === current && visible() && video.paused) requestPlayback(current)
  }, nativeAutoplayDelay)
}

function updatePlayback() {
  if (!motionAllowed()) {
    stop()
    return
  }
  if (attempt) {
    if (!visible()) {
      if (!video.hasAttribute('data-presented')) {
        autoStarted = false
        stop()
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
  if (!autoStarted && paintedPoster && paintedPoster === poster.currentSrc && poster.complete && visible()) {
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
    return
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (source !== poster.currentSrc || !poster.complete || !poster.naturalWidth) return
    paintedPoster = source
    updatePlayback()
  }))
}

video.addEventListener('playing', () => {
  if (!attempt) return
  clearTimeout(attempt.autoplayRetry)
  if (video.hasAttribute('data-presented')) clearDeadline(attempt)
})
video.addEventListener('timeupdate', () => {
  if (!attempt || !visible() || video.paused || video.currentTime === 0 ||
      video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.hasAttribute('data-presented')) return
  video.setAttribute('data-presented', '')
  if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) clearDeadline(attempt)
})
video.addEventListener('waiting', () => {
  if (attempt && !video.paused) armDeadline(attempt)
})
video.addEventListener('error', () => {
  if (video.error) stop()
})
video.addEventListener('click', stop)
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && visible()) stop()
})

poster.addEventListener('load', preparePoster)
if (poster.complete) preparePoster()
document.addEventListener('visibilitychange', updatePlayback)
reducedMotion.addEventListener('change', updatePlayback)
connection?.addEventListener('change', updatePlayback)
new IntersectionObserver(([entry]) => {
  inView = entry.isIntersecting
  updatePlayback()
}).observe(video)
updatePlayback()
