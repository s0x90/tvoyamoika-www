const stage = document.querySelector('[data-hero-stage]')
const poster = stage.querySelector('picture img')
const video = stage.querySelector('[data-hero-video]')
const hint = stage.querySelector('[data-hero-motion-hint]')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const desktopPointer = matchMedia('(hover: hover) and (pointer: fine)')
const connection = navigator.connection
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
  const { deadline, frame } = attempt
  attempt = undefined
  clearTimeout(deadline)
  if (frame !== undefined) video.cancelVideoFrameCallback(frame)
  video.pause()
  video.removeAttribute('data-presented')
  video.removeAttribute('src')
  video.load()
  hint.hidden = true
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

function offerGesture() {
  stage.setAttribute('data-awaiting-gesture', '')
  stage.setAttribute('aria-describedby', hint.id)
  stage.tabIndex = 0
  hint.hidden = false
}

function clearGesture() {
  if (!stage.hasAttribute('data-awaiting-gesture')) return
  stage.removeAttribute('data-awaiting-gesture')
  stage.removeAttribute('aria-describedby')
  stage.removeAttribute('tabindex')
  hint.hidden = true
}

function play(current) {
  armDeadline(current)
  video.play().catch((error) => {
    if (attempt !== current || current.pausedForVisibility || video.ended) return
    const needsGesture = error.name === 'NotAllowedError' && !current.fromGesture &&
      !video.hasAttribute('data-presented')
    stop()
    if (needsGesture) offerGesture()
  })
}

function present(current) {
  if (attempt !== current) return
  current.frame = undefined
  video.setAttribute('data-presented', '')
  hint.hidden = false
  if (!video.paused && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) clearDeadline(current)
}

function start(fromGesture = false) {
  const current = { fromGesture, pausedForVisibility: false }
  attempt = current
  video.muted = true
  const compact = !desktopPointer.matches || video.clientWidth <= 720 || connection?.effectiveType === '3g'
  video.src = compact ? video.dataset.compactSrc : video.dataset.wideSrc
  if (typeof video.requestVideoFrameCallback === 'function') {
    current.frame = video.requestVideoFrameCallback(() => present(current))
  }
  play(current)
}

function startFromGesture() {
  if (!stage.hasAttribute('data-awaiting-gesture') || !motionAllowed()) return
  clearGesture()
  start(true)
}

function updatePlayback() {
  if (!motionAllowed()) {
    stop()
    clearGesture()
    return
  }
  if (attempt) {
    if (video.ended) return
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
      play(attempt)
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
  if (typeof video.requestVideoFrameCallback !== 'function') present(attempt)
  if (video.hasAttribute('data-presented')) clearDeadline(attempt)
})
video.addEventListener('waiting', () => {
  if (attempt && !video.paused && !video.ended) armDeadline(attempt)
})
video.addEventListener('ended', () => {
  if (!attempt || !video.ended) return
  clearDeadline(attempt)
  hint.hidden = true
})
video.addEventListener('error', () => {
  if (video.error) stop()
})
video.addEventListener('click', () => {
  if (attempt && !video.ended) stop()
  else startFromGesture()
})
stage.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.target === stage) startFromGesture()
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && visible() && attempt && !video.ended) stop()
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
