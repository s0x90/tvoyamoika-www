const downloadIdleTimeout = 30000
const cacheLookupTimeout = 1000
const clipCacheName = 'tvoyamoika-hero-video'
const maximumCachedClips = 4
const mp4MimeType = 'video/mp4'

const pendingChanges = new Map()
let pruning = false

function isFullMp4Response(response) {
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  return response.status === 200 && type === mp4MimeType && !response.headers.has('content-range')
}

function contentLength(response) {
  const encoding = response.headers.get('content-encoding')?.toLowerCase()
  const length = response.headers.get('content-length')
  if ((!encoding || encoding === 'identity') && length !== null) return Number(length)
}

async function isValidClip(clip, length, source) {
  if (clip.size < 16 || (length !== undefined && clip.size !== length)) return false
  // The site's fast-start MP4 encodes begin with an ISO Base Media File Type box.
  if (await clip.slice(4, 8).text() !== 'ftyp') return false
  const expectedHash = source.match(/\.([a-f0-9]{12})\.mp4$/)?.[1]
  if (!expectedHash || !window.crypto?.subtle) return true
  const digest = await crypto.subtle.digest('SHA-256', await clip.arrayBuffer())
  const hashPrefix = Array.from(new Uint8Array(digest, 0, expectedHash.length / 2),
    (byte) => byte.toString(16).padStart(2, '0')).join('')
  return hashPrefix === expectedHash
}

async function lookupClip(source, signal) {
  let cache
  let timeout
  let bypass
  let bypassed = false
  const lookup = async () => {
    cache = await window.caches?.open(clipCacheName)
    if (bypassed) return
    const saved = await cache?.match(source)
    if (!saved || bypassed) return
    if (!isFullMp4Response(saved)) return { invalid: true }
    const clip = await saved.blob()
    return await isValidClip(clip, contentLength(saved), source) ? { clip } : { invalid: true }
  }
  const deadline = new Promise((resolve) => {
    bypass = () => {
      bypassed = true
      resolve()
    }
    timeout = setTimeout(bypass, cacheLookupTimeout)
    signal.addEventListener('abort', bypass, { once: true })
  })
  try {
    const result = await Promise.race([lookup().catch(() => undefined), deadline])
    return { cache, ...result }
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', bypass)
  }
}

async function changeCache(source, change) {
  const active = pendingChanges.get(source)
  // Keep only the newest queued mutation if an earlier operation is still pending.
  if (active) {
    active.next = change
    return
  }
  const pending = { next: change }
  pendingChanges.set(source, pending)
  while (pending.next) {
    const apply = pending.next
    pending.next = undefined
    try {
      await apply()
    } catch {
      // Storage is best effort.
    }
  }
  pendingChanges.delete(source)
}

async function pruneCache(cache) {
  if (pruning) return
  pruning = true
  try {
    const entries = await cache.keys()
    const oldest = entries.slice(0, Math.max(0, entries.length - maximumCachedClips))
    await Promise.all(oldest.map((entry) => cache.delete(entry)))
  } catch {
    // Storage is best effort.
  } finally {
    pruning = false
  }
}

function storeClip(cache, source, clip) {
  void changeCache(source, async () => {
    await cache.put(source, new Response(clip, { headers: { 'Content-Length': clip.size } }))
    void pruneCache(cache)
  })
}

async function downloadClip(source, controller, progress, cache) {
  const { signal } = controller
  let idleDeadline
  const resetDeadline = () => {
    clearTimeout(idleDeadline)
    idleDeadline = setTimeout(() => controller.abort(), downloadIdleTimeout)
  }
  resetDeadline()
  try {
    const response = await fetch(source, { cache, priority: 'low', signal })
    if (!isFullMp4Response(response) || !response.body) {
      void response.body?.cancel().catch(() => {})
      return
    }
    const total = contentLength(response)
    const reader = response.body.getReader()
    const chunks = []
    let received = 0
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      resetDeadline()
      chunks.push(value)
      received += value.byteLength
      if (total > 0) progress.value = received / total
    }
    const clip = new Blob(chunks, { type: mp4MimeType })
    if (await isValidClip(clip, total, source)) return clip
  } finally {
    clearTimeout(idleDeadline)
  }
}

export async function loadHeroClip(source, controller, progress) {
  const { signal } = controller
  signal.throwIfAborted()
  const { cache, clip: saved, invalid } = await lookupClip(source, signal)
  signal.throwIfAborted()
  const discard = cache && (() => { void changeCache(source, () => cache.delete(source)) })
  if (saved) return { clip: saved, discard }
  if (invalid) discard()
  let clip = await downloadClip(source, controller, progress, invalid ? 'reload' : 'force-cache')
  if (!clip && !invalid) {
    signal.throwIfAborted()
    progress.removeAttribute('value')
    clip = await downloadClip(source, controller, progress, 'reload')
  }
  signal.throwIfAborted()
  if (!clip) throw new Error('Invalid hero video response')
  if (cache) storeClip(cache, source, clip)
  return { clip, discard }
}
