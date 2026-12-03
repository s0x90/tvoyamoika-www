const stage = document.querySelector('[data-hero-stage]')
const poster = stage.querySelector('picture img')
const video = stage.querySelector('[data-hero-video]')
const toggle = stage.querySelector('[data-hero-motion-toggle]')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const desktopPointer = matchMedia('(hover: hover) and (pointer: fine)')
const connection = navigator.connection
const playbackDeadline = 8000

let inView = false
let paintedPoster
let autoStarted = false
let attempt

const motionAllowed = () => !reducedMotion.matches && !connection?.saveData
const canAutoplay = () => motionAllowed() && desktopPointer.matches &&
  connection?.effectiveType === '4g' && connection.downlink >= 4 && connection.rtt <= 150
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
  toggle.textContent = 'Смотреть видео'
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

function play(current) {
  armDeadline(current)
  video.play().catch(() => {
    if (attempt === current && !current.pausedForVisibility && !video.ended) stop()
  })
}

function present(current) {
  if (attempt !== current) return
  current.frame = undefined
  video.setAttribute('data-presented', '')
  if (!video.paused && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) clearDeadline(current)
}

function start(automatic) {
  const current = { automatic, pausedForVisibility: false }
  attempt = current
  toggle.textContent = 'Остановить видео'
  video.muted = true
  const compact = !desktopPointer.matches || video.clientWidth <= 720
  video.src = compact ? video.dataset.compactSrc : video.dataset.wideSrc
  if (typeof video.requestVideoFrameCallback === 'function') {
    current.frame = video.requestVideoFrameCallback(() => present(current))
  }
  play(current)
}

function updatePlayback() {
  toggle.hidden = !motionAllowed()
  if (!motionAllowed() || (attempt?.automatic && !video.ended && !canAutoplay())) {
    stop()
    return
  }
  if (attempt) {
    if (video.ended) return
    if (!visible()) {
      if (!video.hasAttribute('data-presented')) stop()
      else {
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
  if (!autoStarted && paintedPoster && paintedPoster === poster.currentSrc && poster.complete && visible() && canAutoplay()) {
    autoStarted = true
    start(true)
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
  toggle.textContent = 'Вернуть фото'
})
video.addEventListener('error', () => {
  if (video.error) stop()
})
toggle.addEventListener('click', () => {
  // A manual stop or start takes precedence over any later automatic trigger.
  autoStarted = true
  if (attempt) stop()
  else if (motionAllowed()) start(false)
})

poster.addEventListener('load', preparePoster)
if (poster.complete) preparePoster()
document.addEventListener('visibilitychange', updatePlayback)
reducedMotion.addEventListener('change', updatePlayback)
desktopPointer.addEventListener('change', updatePlayback)
connection?.addEventListener('change', updatePlayback)
new IntersectionObserver(([entry]) => {
  inView = entry.isIntersecting
  updatePlayback()
}).observe(video)
updatePlayback()
