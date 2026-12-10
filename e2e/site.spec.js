import { randomUUID } from 'node:crypto'
import { expect, test as base } from '@playwright/test'
import { adminRequestHeader, idempotencyHeader } from '../shared/admin-contract.js'
import { brand } from '../shared/brand.js'
import { credentials, location, startTestApp } from '../test/fixtures.js'

const test = base.extend({
  baseURL: async ({}, use) => {
    const { baseURL, stop } = await startTestApp()
    try {
      const health = await fetch(baseURL + '/healthz')
      expect(health.status, 'Readiness requires a compiled admin build').toBe(200)
      expect(await health.json()).toEqual({ status: 'ok' })
      await use(baseURL)
    } finally {
      await stop()
    }
  },
})

function checkPageErrors(page) {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  return () => expect(errors).toEqual([])
}

const clipUrl = /\/hero-(wide|compact|uhd)\.[^/]+\.mp4$/
const downloadedClip = /^blob:/

async function signIn(page) {
  await page.getByLabel('Логин').fill(credentials.username)
  await page.getByLabel('Пароль').fill(credentials.password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Адреса моек' })).toBeVisible()
}

async function fillLocation(dialog, title) {
  await dialog.getByLabel('Название').fill(title)
  await dialog.getByLabel('Населённый пункт').fill(location.city)
  await dialog.getByLabel('Адрес или ориентир').fill(location.address)
  await dialog.getByLabel('Часы работы').fill(location.hours)
}

async function expectLinkOverMedia(link, media) {
  await expect(link).toBeInViewport({ ratio: 1 })
  const mediaBox = await media.boundingBox()
  const linkBox = await link.boundingBox()
  expect(linkBox.x).toBeGreaterThanOrEqual(mediaBox.x)
  expect(linkBox.y).toBeGreaterThanOrEqual(mediaBox.y)
  expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(mediaBox.x + mediaBox.width)
  expect(linkBox.y + linkBox.height).toBeLessThanOrEqual(mediaBox.y + mediaBox.height)
}

async function expectLinkBelowMedia(link, media) {
  await expect(link).toBeInViewport({ ratio: 1 })
  const mediaBox = await media.boundingBox()
  expect((await link.boundingBox()).y).toBeGreaterThanOrEqual(mediaBox.y + mediaBox.height)
}

async function expectClipToMatchPosterAspectRatio(video, poster) {
  await expect(video).toHaveAttribute('data-presented', '')
  const { width, height } = await poster.evaluate((image) => ({
    width: image.naturalWidth,
    height: image.naturalHeight,
  }))
  expect(height).toBeGreaterThan(0)
  const clipAspectRatio = await video.evaluate((clip) => clip.videoWidth / clip.videoHeight)
  // Responsive images expose integer, density-corrected intrinsic dimensions.
  expect(Math.abs(width - height * clipAspectRatio)).toBeLessThanOrEqual(1)
}

test.describe('public site without JavaScript', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  function blockWebFonts(page) {
    return page.route('**/static/fonts/*.woff2', (route) => route.abort())
  }

  for (const useFallbackFonts of [false, true]) {
    const fonts = useFallbackFonts ? 'fallback fonts' : 'Onest'
    test(`keeps header icons and links on one row at 320 px with ${fonts}`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 844 })
      if (useFallbackFonts) await blockWebFonts(page)
      await page.goto('/')
      await page.evaluate(() => document.fonts.ready)

      const nav = page.getByRole('navigation', { name: 'Основная навигация' })
      const programs = nav.getByRole('link', { name: 'Программы', exact: true })
      const instructions = nav.getByRole('link', { name: 'Как помыть', exact: true })
      const locations = nav.getByRole('link', { name: 'Адреса', exact: true })
      const row = (await programs.boundingBox()).y
      for (const link of [programs, instructions, locations]) {
        await expect(link).toBeInViewport({ ratio: 1 })
        await expect(link.locator('svg[aria-hidden="true"]')).toBeVisible()
        expect((await link.boundingBox()).y).toBe(row)
      }

      await locations.press('Enter')
      await expect(page).toHaveURL(/#locations$/)
      await expect(page.locator('#locations')).toBeInViewport()
    })
  }

  async function openHomeWithDefaultFont(page, viewport, fontSize) {
    await page.setViewportSize(viewport)
    const session = await page.context().newCDPSession(page)
    await session.send('Page.setFontSizes', { fontSizes: { standard: fontSize } })
    await page.goto('/')
    await page.evaluate(() => document.fonts.ready)
    await expect(page.locator('html')).toHaveCSS('font-size', `${fontSize}px`)
  }

  async function expectHeaderLinksClickable(page) {
    const nav = page.getByRole('navigation', { name: 'Основная навигация' })
    const links = nav.getByRole('link')
    await expect(links).toHaveCount(3)
    for (const link of await links.all()) {
      await expect(link).toBeInViewport({ ratio: 1 })
      await expect(link.locator('svg[aria-hidden="true"]')).toBeInViewport({ ratio: 1 })
      await link.click({ trial: true })
    }
  }

  async function expectInitialLocationLinkUsable(page) {
    const hero = page.locator('[data-hero-stage]')
    const locationsLink = hero.getByRole('link', { name: 'Найти мойку', exact: true })
    await expect(locationsLink).toBeInViewport({ ratio: 1 })
    await expectHeaderLinksClickable(page)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)

    await locationsLink.click()
    await expect(page).toHaveURL(/#locations$/)
  }

  test('keeps header links in the viewport at a larger default font size', async ({ page }) => {
    await openHomeWithDefaultFont(page, { width: 860, height: 844 }, 32)
    const root = page.locator('html')
    const { clientWidth, scrollWidth } = await root.evaluate(({ clientWidth, scrollWidth }) => ({
      clientWidth, scrollWidth,
    }))
    expect(scrollWidth).toBe(clientWidth)
    await expectHeaderLinksClickable(page)
  })

  for (const { width, height, fontSize, isMobile } of [
    { width: 320, height: 360, fontSize: 17, isMobile: true },
    { width: 560, height: 460, fontSize: 32, isMobile: true },
    { width: 910, height: 360, fontSize: 32, isMobile: false },
  ]) {
    test.describe(() => {
      test.use({ isMobile, hasTouch: isMobile })
      test(`keeps the hero location link visible at ${width} × ${height} with a ${fontSize} px default font`, async ({ page }) => {
        await openHomeWithDefaultFont(page, { width, height }, fontSize)
        await expectInitialLocationLinkUsable(page)
      })
    })
  }

  test('keeps the hero location link visible at 320 × 360 with room reserved for a scrollbar', async ({ page }) => {
    await blockWebFonts(page)
    // Reserve a classic scrollbar's width regardless of the host's scrollbar settings.
    await page.route(/\/static\/site\.css(?:\?.*)?$/, async (route) => {
      const response = await route.fetch()
      const body = await response.text()
      await route.fulfill({ response, body: body + '\n:root { padding-inline-end: 15px; }' })
    })
    await openHomeWithDefaultFont(page, { width: 320, height: 360 }, 16)
    const reservedWidth = await page.evaluate(() => innerWidth - document.body.clientWidth)
    expect(reservedWidth).toBe(15)
    await expectInitialLocationLinkUsable(page)
  })

  test('renders the homepage, jumps to locations and expands the FAQ', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveTitle(/Твоя Мойка/)
    const accountLinks = page.locator(`a[href="${brand.accountUrl}"]`)
    await expect(accountLinks).toHaveCount(2)
    for (const link of await accountLinks.all()) await expect(link).toBeHidden()
    const hero = page.locator('[data-hero-stage]')
    await expect(page.getByRole('region', { name: 'Твоя Мойка' })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(hero.getByRole('heading', { level: 1, name: 'Твоя Мойка' })).toHaveCount(1)
    await expect(hero.getByText('Выберите программу и помойте автомобиль в своём темпе.')).toHaveCount(0)
    const heroMedia = hero.locator('[data-hero-media]')
    await expect(heroMedia.getByRole('button')).toHaveCount(0)
    await expect(heroMedia).toHaveCSS('mask-image', 'none')
    const heroImage = heroMedia.locator('img')
    await expect(heroImage).toBeVisible()
    await expect.poll(() => heroImage.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0)
    await expect(page.getByRole('heading', { name: 'Активная пена' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Сушка' })).toBeVisible()
    const locationsLink = hero.getByRole('link', { name: 'Найти мойку' })
    await expectLinkBelowMedia(locationsLink, heroMedia)
    await locationsLink.click()
    await expect(page).toHaveURL(/#locations$/)
    await expect(page.getByRole('heading', { name: 'Найти мойку' })).toBeInViewport()

    const answer = page.getByText('Вы заезжаете в свободный бокс', { exact: false })
    await expect(answer).toBeHidden()
    await page.getByText('Как работает мойка самообслуживания?', { exact: true }).click()
    await expect(answer).toBeVisible()
  })

  for (const { width, height, isMobile, fullBleed, linkBelow } of [
    { width: 2560, height: 1440, isMobile: false, fullBleed: true, linkBelow: false },
    { width: 3440, height: 1300, isMobile: false, fullBleed: false, linkBelow: false },
    { width: 3440, height: 760, isMobile: false, fullBleed: false, linkBelow: true },
    { width: 926, height: 320, isMobile: true, fullBleed: false, linkBelow: true },
    { width: 390, height: 844, isMobile: true, fullBleed: true, linkBelow: true },
    { width: 390, height: 260, isMobile: true, fullBleed: false, linkBelow: true },
  ]) {
    test(`keeps the whole car in the hero frame at ${width} × ${height}`, async ({ browser, baseURL }) => {
      const page = await browser.newPage({
        baseURL, javaScriptEnabled: false, viewport: { width, height }, isMobile, hasTouch: isMobile,
      })
      try {
        await page.goto('/')
        const hero = page.locator('[data-hero-stage]')
        const media = hero.locator('[data-hero-media]')
        const image = media.locator('img')
        const visibleFrame = await image.evaluate(async (image) => {
          await image.decode()
          const { x, width, height } = image.getBoundingClientRect()
          const { objectFit, objectPosition } = getComputedStyle(image)
          const [horizontalPosition, verticalPosition] = objectPosition.split(' ').map(value => parseFloat(value) / 100)
          const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight)
          const visibleWidth = width / (scale * image.naturalWidth)
          const visibleHeight = height / (scale * image.naturalHeight)
          const left = (1 - visibleWidth) * horizontalPosition
          const top = (1 - visibleHeight) * verticalPosition
          return { x, width, left, right: left + visibleWidth, top, bottom: top + visibleHeight, objectFit, objectPosition }
        })

        const video = media.locator('video')
        expect(await video.boundingBox()).toEqual(await image.boundingBox())
        expect(visibleFrame.objectFit).toBe('cover')
        await expect(video).toHaveCSS('object-fit', visibleFrame.objectFit)
        await expect(video).toHaveCSS('object-position', visibleFrame.objectPosition)

        if (fullBleed) {
          expect(visibleFrame.x).toBe(0)
          expect(visibleFrame.width).toBe(width)
        } else {
          expect(visibleFrame.width).toBeLessThan(width)
          expect(visibleFrame.x + visibleFrame.width / 2).toBeCloseTo(width / 2, 1)
        }
        // Car silhouette at 640 × 360, with clearance for the roof, tires and bumpers
        // in the opening poster, the rinse encodes and the final held frame.
        expect(visibleFrame.left).toBeLessThanOrEqual(52 / 640)
        expect(visibleFrame.right).toBeGreaterThanOrEqual(590 / 640)
        expect(visibleFrame.top).toBeLessThanOrEqual(85 / 360)
        expect(visibleFrame.bottom).toBeGreaterThanOrEqual(318 / 360)

        const link = hero.getByRole('link', { name: 'Найти мойку' })
        if (linkBelow) {
          await expectLinkBelowMedia(link, media)
        } else {
          await expectLinkOverMedia(link, image)
          expect((await link.boundingBox()).x - visibleFrame.x).toBeLessThan(visibleFrame.width * .1)
        }
        await link.press('Enter')
        await expect(page).toHaveURL(/#locations$/)
      } finally {
        await page.close()
      }
    })
  }

  test('keeps the hero location link below the media and visible in short viewports', async ({ browser, baseURL }) => {
    const viewports = [
      { width: 1024, height: 420, isMobile: false },
      { width: 844, height: 390, isMobile: true },
      { width: 740, height: 360, isMobile: true },
      { width: 667, height: 375, isMobile: true },
      { width: 667, height: 280, isMobile: true },
    ]

    for (const { width, height, isMobile } of viewports) {
      await test.step(`${width} × ${height}`, async () => {
        const page = await browser.newPage({
          baseURL, javaScriptEnabled: false, viewport: { width, height }, isMobile, hasTouch: isMobile,
        })
        try {
          await page.goto('/')
          const hero = page.locator('[data-hero-stage]')
          const media = hero.locator('[data-hero-media]')
          const link = hero.getByRole('link', { name: 'Найти мойку' })
          await expectLinkBelowMedia(link, media)
          const mediaBox = await media.boundingBox()
          expect(mediaBox.x).toBe(0)
          expect(mediaBox.width).toBe(width)
        } finally {
          await page.close()
        }
      })
    }
  })
})

async function setConnection(page, settings = null) {
  await page.addInitScript((settings) => {
    const connection = settings ? Object.assign(new EventTarget(), settings) : undefined
    Object.defineProperty(navigator, 'connection', { value: connection })
  }, settings)
}

async function scrollHeroToViewportEdge(video) {
  await video.evaluate((element) => window.scrollTo(0, window.scrollY + element.getBoundingClientRect().bottom))
  await expect.poll(() => video.evaluate((element) => element.getBoundingClientRect().bottom)).toBe(0)
  await expect(video).not.toBeInViewport()
}

async function setDocumentHidden(page, hidden) {
  await page.evaluate((hidden) => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
}

async function deferFirstHeroRequest(page) {
  const release = Promise.withResolvers()
  const requested = Promise.withResolvers()
  await page.route(clipUrl, async (route) => {
    requested.resolve()
    await release.promise
    await route.abort()
  }, { times: 1 })
  return { release: release.resolve, requested: requested.promise }
}

test.describe('hero motion on touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('autoplays the high-quality clip on a slow touch connection and keeps both actions tappable', async ({ page }) => {
    await setConnection(page, { effectiveType: '3g', downlink: 1.6, rtt: 180 })
    const clip = page.waitForRequest(clipUrl)
    await page.goto('/')
    const stage = page.locator('[data-hero-stage]')
    const video = stage.locator('[data-hero-video]')
    expect((await clip).url()).toMatch(/hero-wide\./)
    await expectClipToMatchPosterAspectRatio(video, stage.locator('[data-hero-media] img'))
    await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeGreaterThan(0.1)
    const stopButton = stage.getByRole('button', { name: 'Остановить видео' })
    const locationsLink = stage.getByRole('link', { name: 'Найти мойку' })
    expect(await stopButton.boundingBox()).toEqual(await video.boundingBox())
    await expectLinkBelowMedia(locationsLink, video)
    await locationsLink.tap({ trial: true })
    await stopButton.tap()
    await expect(video).toHaveJSProperty('paused', true)
    await expect(video).toHaveAttribute('data-presented', '')
    await expect(stopButton).toHaveCount(0)
    await locationsLink.tap()
    await expect(page).toHaveURL(/#locations$/)
  })
})

test.describe('hero motion on desktop', () => {
  async function focusStopWithKeyboard(page, browserName, locationsLink) {
    await locationsLink.focus()
    // WebKit's default Mac key mode uses Option to tab through clickable items.
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab')
  }
  test.describe('on a high-density desktop', () => {
    test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 })

    for (const [downlink, variant] of [[10, 'uhd'], [5, 'wide'], [2.5, 'wide'], [0, 'wide'], [null, 'wide']]) {
      const estimate = downlink === null ? 'no network estimate' : `a ${downlink} Mbps estimate`
      test(`loads the ${variant} clip with ${estimate}`, async ({ page }) => {
        await setConnection(page, downlink === null ? null : { downlink, effectiveType: '4g' })
        const clip = page.waitForRequest(clipUrl)
        await page.goto('/')
        const video = page.locator('[data-hero-video]')
        expect((await clip).url()).toMatch(new RegExp(`hero-${variant}\\.`))
        await expectClipToMatchPosterAspectRatio(video, page.locator('[data-hero-media] img'))
        // Keep the rinse dissolve at about 8.2 seconds and limit the hold before the reveal.
        const duration = await video.evaluate((clip) => clip.duration)
        expect(duration).toBeGreaterThanOrEqual(8.2)
        expect(duration).toBeLessThanOrEqual(8.5)
      })
    }
  })

  async function letClipEnd(video) {
    await video.evaluate((element) => new Promise((resolve) => {
      element.addEventListener('ended', resolve, { once: true })
      element.currentTime = element.duration - 0.4
    }))
    await expect(video).toHaveJSProperty('ended', true)
  }

  test('waits for collapsed hero media to expand before playing', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 140 })
    await setConnection(page)
    await page.goto('/')

    const video = page.locator('[data-hero-video]')
    await expect(video).toHaveCSS('height', '0px')
    await page.locator('[data-hero-media] img').evaluate(async (image) => {
      await image.decode()
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    await expect(video).not.toHaveAttribute('src')

    await page.setViewportSize({ width: 1000, height: 700 })
    await expect(video).toHaveAttribute('data-presented', '')
  })

  test('moves focus out of collapsed media and restores its stop action on expansion', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 })
    await setConnection(page)
    await page.goto('/')

    const video = page.locator('[data-hero-video]')
    const stopButton = page.getByRole('button', { name: 'Остановить видео' })
    const locationsLink = page.getByRole('link', { name: 'Найти мойку' })
    await expect(stopButton).toBeVisible()
    await stopButton.focus()
    await expect(stopButton).toBeFocused()

    await page.setViewportSize({ width: 1000, height: 140 })
    await expect(stopButton).toHaveCount(0)
    await expect(locationsLink).toBeFocused()
    await expect(video).toHaveAttribute('data-presented', '')
    await expect(video).toHaveJSProperty('paused', true)
    const pausedAt = await video.evaluate((element) => element.currentTime)
    expect(pausedAt).toBeGreaterThan(0)

    await page.setViewportSize({ width: 1000, height: 700 })
    await expect(stopButton).toBeVisible()
    await expect(locationsLink).toBeFocused()
    await expect(video).toHaveJSProperty('paused', false)
    await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeGreaterThan(pausedAt)
  })

  for (const hideTab of [false, true]) {
    const reason = hideTab ? 'hiding the tab' : 'scrolling out of view'
    test(`retries a passive download interrupted by ${reason}`, async ({ page }) => {
      await page.setViewportSize({ width: 1200, height: 700 })
      await setConnection(page)
      await page.addInitScript(() => {
        const fetch = window.fetch
        window.fetch = (url, options) => {
          options?.signal?.addEventListener('abort', () => {
            document.querySelector('[data-hero-video]').setAttribute('data-download-aborted', '')
          }, { once: true })
          return fetch(url, options)
        }
      })
      const request = await deferFirstHeroRequest(page)
      const video = page.locator('[data-hero-video]')
      const progress = page.getByRole('progressbar', { name: 'Загрузка видео' })
      try {
        await page.goto('/', { waitUntil: 'domcontentloaded' })
        await request.requested
        await expect(progress).toBeVisible()
        if (hideTab) await setDocumentHidden(page, true)
        else await scrollHeroToViewportEdge(video)
        await expect(progress).toBeHidden()
        await expect(video).toHaveAttribute('data-download-aborted', '')
        await expect(video).not.toHaveAttribute('src')
      } finally {
        request.release()
      }

      if (hideTab) await setDocumentHidden(page, false)
      else await page.evaluate(() => window.scrollTo(0, 0))
      await expect(video).toHaveAttribute('data-presented', '')
    })
  }

  for (const [label, setting, blocked, allowed] of [
    ['reduced motion', 'reducedMotion', 'reduce', 'no-preference'],
    ['Save-Data', 'saveData', true, false],
    ['2G', 'effectiveType', '2g', '4g'],
  ]) {
    const changePolicy = (page, value) => setting === 'reducedMotion'
      ? page.emulateMedia({ reducedMotion: value })
      : page.evaluate(({ setting, value }) => {
        navigator.connection[setting] = value
        navigator.connection.dispatchEvent(new Event('change'))
      }, { setting, value })

    test(`retries an unpresented clip after ${label} is disabled`, async ({ page }) => {
      await setConnection(page, { effectiveType: '4g', saveData: false })

      const request = await deferFirstHeroRequest(page)
      const video = page.locator('[data-hero-video]')
      try {
        await page.goto('/', { waitUntil: 'domcontentloaded' })
        await request.requested
        const progress = page.getByRole('progressbar', { name: 'Загрузка видео' })
        await expect(progress).toBeVisible()
        await changePolicy(page, blocked)
        await expect(progress).toBeHidden()
        await expect(video).not.toHaveAttribute('src')
      } finally {
        request.release()
      }

      await changePolicy(page, allowed)
      await expect(video).toHaveAttribute('data-presented', '')
      await expect(page.getByRole('button', { name: 'Остановить видео' })).toBeVisible()
    })

    test(`retains the last frame when ${label} blocks motion after completion`, async ({ page }) => {
      await setConnection(page, { effectiveType: '4g', saveData: false })
      await page.goto('/')
      const video = page.locator('[data-hero-video]')
      await expect(video).toHaveAttribute('data-presented', '')
      await letClipEnd(video)

      const policyChanged = page.evaluate((setting) => {
        const source = setting === 'reducedMotion'
          ? matchMedia('(prefers-reduced-motion: reduce)')
          : navigator.connection
        window.policyChanged = new Promise((resolve) => source.addEventListener('change', resolve, { once: true }))
      }, setting)
      await policyChanged
      await changePolicy(page, blocked)
      await page.evaluate(() => window.policyChanged.then(() => undefined))
      await expect(video).toHaveJSProperty('ended', true)
      await expect(video).toHaveAttribute('src', downloadedClip)
      await expect(video).toHaveAttribute('data-presented', '')
    })
  }

  test('waits for the poster request to fail before playing the clip', async ({ page }) => {
    await setConnection(page)
    let clipRequests = 0
    page.on('request', (request) => {
      if (clipUrl.test(request.url())) clipRequests += 1
    })
    const releasePoster = Promise.withResolvers()
    const posterRequested = Promise.withResolvers()
    await page.route(/\/hero-\d+\.[^/]+\.webp$/, async (route) => {
      posterRequested.resolve()
      await releasePoster.promise
      await route.fulfill({ status: 404 })
    })

    const video = page.locator('[data-hero-video]')
    const poster = page.locator('[data-hero-media] img')
    try {
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await posterRequested.promise
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(poster).toHaveJSProperty('complete', false)
      await expect(video).not.toHaveAttribute('src')
      expect(clipRequests).toBe(0)
    } finally {
      releasePoster.resolve()
    }

    await expect(poster).toHaveJSProperty('complete', true)
    await expect(poster).toHaveJSProperty('naturalWidth', 0)
    await expect(video).toHaveAttribute('data-presented', '')
  })

  test('autoplays when the poster loads but explicit decoding fails', async ({ page }) => {
    await setConnection(page)
    await page.addInitScript(() => {
      HTMLImageElement.prototype.decode = () => Promise.reject(new DOMException('Decode interrupted', 'EncodingError'))
    })
    await page.goto('/')
    const poster = page.locator('[data-hero-media] img')
    await expect.poll(() => poster.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0)
    const video = page.locator('[data-hero-video]')
    await expect(video).toHaveAttribute('data-presented', '')
  })

  async function publishMappedWash(page, request) {
    const headers = { [adminRequestHeader]: '1' }
    await expect(await request.post('/admin/api/session', { headers, data: credentials })).toBeOK()
    await expect(await request.post('/admin/api/content/locations', {
      headers: { ...headers, [idempotencyHeader]: randomUUID() },
      data: { ...location, coordinates: '54.740482, 55.798394', published: true },
    })).toBeOK()
    await page.route('https://yandex.ru/map-widget/**', (route) => route.fulfill({ contentType: 'text/html', body: 'Map' }))
  }

  test('shows download progress and reveals the map while the high-quality clip finishes loading', async ({ page, request }) => {
    const assertNoPageErrors = checkPageErrors(page)
    await publishMappedWash(page, request)
    await setConnection(page, { effectiveType: '3g', downlink: 0.6 })
    await page.addInitScript(() => {
      const release = new Promise((resolve) => { window.releaseHeroDownload = resolve })
      const fetchClip = window.fetch
      window.fetch = async (url, options) => {
        const response = await fetchClip(url, options)
        const clip = new Uint8Array(await response.arrayBuffer())
        const halfway = Math.floor(clip.byteLength / 2)
        const stream = new ReadableStream({
          async start(controller) {
            controller.enqueue(clip.subarray(0, halfway))
            await release
            controller.enqueue(clip.subarray(halfway))
            controller.close()
          },
        })
        return new Response(stream, { headers: response.headers })
      }
    })

    await page.goto('/')
    await expect(page).toHaveTitle(/Твоя Мойка/)
    const stage = page.locator('[data-hero-stage]')
    const video = stage.locator('[data-hero-video]')
    const progress = stage.getByRole('progressbar', { name: 'Загрузка видео' })
    const showLocations = stage.getByRole('button', { name: 'Показать адреса моек' })
    const addresses = stage.getByRole('navigation', { name: 'Адреса моек' })
    const map = stage.getByRole('region', { name: 'Карта моек' })
    await expect.poll(() => progress.evaluate((element) => element.value)).toBeCloseTo(0.5)
    expect(await showLocations.evaluate((button) => getComputedStyle(button, '::after').content))
      .toBe('"Показать адреса моек"')
    await expect(stage.locator('picture img')).toBeVisible()
    await expect(video).not.toHaveAttribute('src')
    await expect(map).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(progress).toBeVisible()
    await showLocations.focus()
    await showLocations.press('Enter')
    await expect(addresses.getByRole('link').first()).toBeFocused()
    await expect(map).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(progress).toBeVisible()
    await scrollHeroToViewportEdge(video)
    await setDocumentHidden(page, true)
    await expect(progress).toBeVisible()
    await page.evaluate(() => window.releaseHeroDownload())
    await expect(progress).toBeHidden()
    await expect(stage.locator('[data-hero-progress]')).toHaveJSProperty('value', 1)
    await setDocumentHidden(page, false)
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(video).toBeInViewport()
    await expect(video).not.toHaveAttribute('src')
    await expect(addresses).toBeVisible()
    await expect(map).toBeVisible()
    assertNoPageErrors()
  })

  test('reuses the completed clip on a normal reload without transferring video bytes', async ({ playwright, browserName, baseURL }) => {
    // WebKit's private browsing contexts discard Cache Storage entries on reload.
    const context = await playwright[browserName].launchPersistentContext('', { baseURL })
    try {
      const [page] = context.pages()
      await setConnection(page)
      const video = page.locator('[data-hero-video]')
      const transferredBytes = () => page.evaluate(() =>
        performance.getEntriesByType('resource')
          .filter((entry) => entry.initiatorType === 'fetch' && entry.name.endsWith('.mp4'))
          .map((entry) => entry.transferSize))

      await page.goto('/')
      await expect(video).toHaveAttribute('data-presented', '')
      const firstLoad = await transferredBytes()
      expect(firstLoad).toHaveLength(1)
      expect(firstLoad[0]).toBeGreaterThan(0)

      await page.reload()
      await expect(video).toHaveAttribute('data-presented', '')
      expect((await transferredBytes()).every((size) => size === 0)).toBe(true)
    } finally {
      await context.close()
    }
  })

  for (const [object, method] of [
    ['CacheStorage', 'open'],
    ['Cache', 'match'],
    ['Response', 'blob'],
    ['Cache', 'put'],
    ['Cache', 'keys'],
  ]) {
    test(`plays while Cache Storage ${method} never settles`, async ({ page }) => {
      await setConnection(page)
      await page.addInitScript(({ object, method }) => {
        if (method === 'blob') {
          Cache.prototype.match = () => Promise.resolve(new Response('cached MP4', {
            headers: { 'Content-Type': 'video/mp4' },
          }))
        }
        window[object].prototype[method] = () => {
          window.stalledHeroCache = true
          return new Promise(() => {})
        }
      }, { object, method })

      await page.goto('/')
      await expect(page.locator('[data-hero-video]')).toHaveAttribute('data-presented', '')
      await expect(page.getByRole('progressbar', { name: 'Загрузка видео' })).toBeHidden()
      expect(await page.evaluate(() => window.stalledHeroCache)).toBe(true)
    })
  }

  const heroCache = 'tvoyamoika-hero-video'
  const cachedClipSize = (page, source) => page.evaluate(async ({ source, heroCache }) => {
    const cache = await caches.open(heroCache)
    const response = await cache.match(source)
    return (await response?.blob())?.size ?? 0
  }, { source, heroCache })
  const seedCorruptClip = (page, source) => page.evaluate(async ({ source, heroCache }) => {
    const cache = await caches.open(heroCache)
    await cache.put(source, new Response('0000ftypisom0000', {
      headers: { 'Content-Type': 'video/mp4' },
    }))
  }, { source, heroCache })

  test('replaces a corrupt Cache Storage entry with a fresh download', async ({ page }) => {
    await setConnection(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addInitScript(() => {
      const request = window.fetch
      window.fetch = (url, options) => {
        window.heroRequestCacheMode = options?.cache
        return request(url, options)
      }
    })
    await page.goto('/')
    const video = page.locator('[data-hero-video]')
    const source = await video.getAttribute('data-wide-src')
    await seedCorruptClip(page, source)

    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(video).toHaveAttribute('data-presented', '')
    expect(await page.evaluate(() => window.heroRequestCacheMode)).toBe('reload')
    await expect.poll(() => cachedClipSize(page, source)).toBeGreaterThan(1000000)
  })

  test('refreshes a corrupt immutable HTTP response once', async ({ page }) => {
    await setConnection(page)
    await page.addInitScript(() => {
      const request = window.fetch
      window.heroRequestCacheModes = []
      window.fetch = (url, options) => {
        window.heroRequestCacheModes.push(options.cache)
        if (options.cache === 'force-cache') return Promise.resolve(new Response('0000ftypisom0000', {
          headers: { 'Content-Type': 'video/mp4' },
        }))
        return request(url, options)
      }
    })

    await page.goto('/')
    await expect(page.locator('[data-hero-video]')).toHaveAttribute('data-presented', '')
    expect(await page.evaluate(() => window.heroRequestCacheModes)).toEqual(['force-cache', 'reload'])
  })

  for (const [label, status, type, body, length] of [
    ['partial response', 206, 'video/mp4', '0000ftypisom0000', 16],
    ['wrong MIME type', 200, 'text/html', '0000ftypisom0000', 16],
    ['empty response', 200, 'video/mp4', '', 0],
    ['short response', 200, 'video/mp4', '0000ftypisom0000', 32],
    ['mislabeled response', 200, 'video/mp4', '<html>Unavailable</html>', 24],
  ]) {
    test(`rejects an invalid hero download (${label})`, async ({ page }) => {
      await setConnection(page)
      await page.addInitScript(({ status, type, body, length }) => {
        const put = Cache.prototype.put
        Cache.prototype.put = function (...args) {
          window.cachedRejectedHero = true
          return put.apply(this, args)
        }
        const create = URL.createObjectURL
        URL.createObjectURL = (blob) => {
          window.presentedRejectedHero = true
          return create(blob)
        }
        window.fetch = async () => {
          window.invalidHeroResponse = true
          return new Response(body, {
            status, headers: { 'Content-Type': type, 'Content-Length': length },
          })
        }
      }, { status, type, body, length })

      await page.goto('/')
      await expect.poll(() => page.evaluate(() => window.invalidHeroResponse)).toBe(true)
      await expect(page.getByRole('progressbar', { name: 'Загрузка видео' })).toBeHidden()
      await expect(page.locator('[data-hero-video]')).not.toHaveAttribute('src')
      expect(await page.evaluate(() => [
        window.cachedRejectedHero, window.presentedRejectedHero,
      ])).toEqual([undefined, undefined])
    })
  }

  const injectDecoderError = (video) => video.evaluate((clip) => {
    Object.defineProperty(clip, 'error', { value: { code: MediaError.MEDIA_ERR_DECODE } })
    clip.dispatchEvent(new Event('error'))
  })

  test('keeps a decoder eviction ordered after an earlier pending delete', async ({ page }) => {
    await setConnection(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addInitScript(() => {
      const remove = Cache.prototype.delete
      const delay = new Promise((resolve) => { window.releaseFirstRemoval = resolve })
      window.cacheRemovals = 0
      Cache.prototype.delete = async function (...args) {
        window.cacheRemovals += 1
        if (window.cacheRemovals === 1) await delay
        return remove.apply(this, args)
      }
    })

    await page.goto('/')
    const video = page.locator('[data-hero-video]')
    const source = await video.getAttribute('data-wide-src')
    await seedCorruptClip(page, source)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(video).toHaveAttribute('data-presented', '')
    expect(await page.evaluate(() => window.cacheRemovals)).toBe(1)
    await injectDecoderError(video)
    await expect(video).not.toHaveAttribute('src')
    await page.evaluate(() => window.releaseFirstRemoval())
    await expect.poll(() => page.evaluate(() => window.cacheRemovals)).toBe(2)
    await expect.poll(() => cachedClipSize(page, source)).toBe(0)
  })

  test('evicts the clip after a decoder error while cache pruning stalls', async ({ page }) => {
    await setConnection(page)
    await page.addInitScript(() => { Cache.prototype.keys = () => new Promise(() => {}) })
    await page.goto('/')
    const video = page.locator('[data-hero-video]')
    const source = await video.getAttribute('data-wide-src')
    await expect(video).toHaveAttribute('data-presented', '')
    await expect.poll(() => cachedClipSize(page, source)).toBeGreaterThan(0)
    await injectDecoderError(video)
    await expect(video).not.toHaveAttribute('src')
    await expect.poll(() => cachedClipSize(page, source)).toBe(0)
  })

  test('holds the clicked frame while the addresses and map fade in, then falls back on a media error', async ({ page, request }) => {
    const assertNoPageErrors = checkPageErrors(page)
    await publishMappedWash(page, request)
    await setConnection(page)
    await page.goto('/')

    const video = page.locator('[data-hero-video]')
    const stopButton = page.getByRole('button', { name: 'Остановить видео' })
    const addresses = page.locator('[data-hero-addresses]')
    const map = page.locator('[data-hero-map]')
    await expect(addresses).toBeHidden()
    await expect(map).toBeHidden()
    await expect(stopButton).toBeVisible()
    await video.evaluate((clip) => {
      document.querySelector('[data-hero-stop]').addEventListener('click', () => {
        clip.dataset.clickedAt = clip.currentTime
      }, { capture: true, once: true })
    })
    await stopButton.click()

    const clickedAt = Number(await video.getAttribute('data-clicked-at'))
    expect(clickedAt).toBeGreaterThan(0)
    await expect(video).toHaveJSProperty('paused', true)
    await expect(video).toHaveJSProperty('ended', false)
    await expect(video).toHaveAttribute('data-presented', '')
    await expect(stopButton).toHaveCount(0)
    for (const panel of [addresses, map]) {
      await expect(panel).toHaveCSS('animation-name', 'hero-panel-in')
      await expect(panel).toHaveCSS('animation-duration', '0.25s')
      await expect(panel).toHaveCSS('opacity', '1')
    }
    await expect(page.locator('[data-hero-map-frame]')).toHaveAttribute('src', /map-widget/)
    await page.locator('#locations').scrollIntoViewIfNeeded()
    await expect(video).not.toBeInViewport()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(video).toBeInViewport()
    await expect(video).toHaveAttribute('src', downloadedClip)
    await expect(video).toHaveAttribute('data-presented', '')
    expect(await video.evaluate((clip) => clip.currentTime)).toBeCloseTo(clickedAt, 1)

    await video.evaluate((clip) => {
      // Inject a decoder error after the real clip has loaded and frozen.
      Object.defineProperty(clip, 'error', { value: { code: MediaError.MEDIA_ERR_DECODE } })
      clip.dispatchEvent(new Event('error'))
    })
    await expect(video).not.toHaveAttribute('data-presented')
    await expect(page.locator('[data-hero-media] img')).toBeVisible()
    await expect(addresses).toBeVisible()
    await expect(map).toBeVisible()
    await expect(page.locator('[data-hero-map-frame]')).toHaveAttribute('src', /map-widget/)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.locator('#locations').scrollIntoViewIfNeeded()
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(video).toBeInViewport()
    await expect(video).not.toHaveAttribute('src')
    await expect(stopButton).toHaveCount(0)
    assertNoPageErrors()
  })

  for (const [outcome, stalled] of [
    ['restores the held frame once per viewport visit', false],
    ['falls back to the poster when correction stalls', true],
  ]) {
    test(`${outcome} after a reset of the keyboard-frozen frame`, async ({ page, request, browserName }) => {
      await publishMappedWash(page, request)
      await setConnection(page)
      if (stalled) await page.clock.install()
      await page.goto('/')

      const video = page.locator('[data-hero-video]')
      const stopButton = page.getByRole('button', { name: 'Остановить видео' })
      const addresses = page.locator('[data-hero-addresses]')
      const map = page.locator('[data-hero-map]')
      await expect(stopButton).toBeVisible()
      await focusStopWithKeyboard(page, browserName, page.getByRole('link', { name: 'Найти мойку' }))
      await expect(stopButton).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(addresses.getByRole('link').first()).toBeFocused()
      await expect(map).toBeVisible()
      await expect(video).toHaveJSProperty('paused', true)

      const heldTime = await video.evaluate((clip, stalled) => {
        const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')
        const heldTime = clip.currentTime
        let recoverySeeks = 0
        Object.defineProperty(clip, 'currentTime', {
          get: () => time.get.call(clip),
          set: (value) => {
            clip.dataset.recoverySeeks = ++recoverySeeks
            if (!stalled) time.set.call(clip, value)
            clip.dispatchEvent(new Event('timeupdate'))
            clip.dispatchEvent(new Event('timeupdate'))
          },
        })
        // Simulate a reset with a notification during the native seek and a delayed seeked event.
        clip.addEventListener('timeupdate', (event) => {
          if (event.isTrusted) event.stopImmediatePropagation()
        }, true)
        time.set.call(clip, 0)
        clip.dataset.resetPending = clip.seeking
        clip.dispatchEvent(new Event('timeupdate'))
        clip.dataset.presentedDuringReset = clip.hasAttribute('data-presented')
        clip.dataset.seeksDuringReset = recoverySeeks
        return heldTime
      }, stalled)
      expect(heldTime).toBeGreaterThan(0)
      await expect(video).toHaveAttribute('data-reset-pending', 'true')
      await expect(video).toHaveAttribute('data-seeks-during-reset', '0')
      await expect(video).toHaveAttribute('data-presented-during-reset', 'false')
      await expect(video).toHaveAttribute('data-recovery-seeks', '1')
      if (stalled) {
        await expect(video).not.toHaveAttribute('data-presented')
        await page.clock.fastForward(8000)
        await expect(video).not.toHaveAttribute('src')
        await video.dispatchEvent('seeked')
        await video.dispatchEvent('timeupdate')
        await page.locator('#locations').scrollIntoViewIfNeeded()
        await page.evaluate(() => window.scrollTo(0, 0))
        await expect(video).toBeInViewport()
        await expect(video).toHaveAttribute('data-recovery-seeks', '1')
        await expect(video).not.toHaveAttribute('src')
        await expect(video).not.toHaveAttribute('data-presented')
        await expect(addresses).toBeVisible()
        await expect(map).toBeVisible()
        return
      }

      async function expectHeldFrame(seeks) {
        await expect.poll(() => video.evaluate((clip, heldTime) => !clip.seeking &&
          clip.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && Math.abs(clip.currentTime - heldTime) < 0.05, heldTime))
          .toBe(true)
        await expect(video).toHaveAttribute('data-recovery-seeks', String(seeks))
        await expect(video).toHaveAttribute('data-presented', '')
        await expect(video).toHaveJSProperty('paused', true)
      }

      await expectHeldFrame(1)
      await video.evaluate((clip) => {
        // Invalidate the frame before the observer can report that it left the viewport.
        Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime').set.call(clip, 0)
        clip.dispatchEvent(new Event('timeupdate'))
        document.querySelector('#locations').scrollIntoView()
      })
      await expect(video).not.toBeInViewport()
      await expect(video).toHaveJSProperty('seeking', false)
      await expect(video).not.toHaveAttribute('data-presented')
      await expect(video).toHaveAttribute('data-recovery-seeks', '1')
      await page.evaluate(() => window.scrollTo(0, 0))
      await expectHeldFrame(2)
    })
  }

  test('reveals the addresses and map after playback, then zooms to a selected wash', async ({ page, request }) => {
    const assertNoPageErrors = checkPageErrors(page)
    const headers = { [adminRequestHeader]: '1' }
    await expect(await request.post('/admin/api/session', { headers, data: credentials })).toBeOK()
    const publishedLocations = [
      { address: location.address, coordinates: '54.740482, 55.798394' },
      { address: 'Тестовый переулок, 2', coordinates: '54.71, 55.94' },
      { address: 'Тестовый проспект, 3' },
    ]
    for (const entry of [...publishedLocations, { address: 'Адрес черновика', coordinates: '54.63, 55.91', published: false }]) {
      await expect(await request.post('/admin/api/content/locations', {
        headers: { ...headers, [idempotencyHeader]: randomUUID() },
        data: { ...location, published: true, ...entry },
      })).toBeOK()
    }
    await page.route('https://yandex.ru/map-widget/**', (route) => route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<button>Карта</button>',
    }))
    await setConnection(page)
    await page.goto('/')
    const media = page.locator('[data-hero-media]')
    await expect(media).toHaveCSS('mask-image', 'none')
    await expect(media).toHaveCSS('width', `${page.viewportSize().width}px`)
    const video = media.locator('[data-hero-video]')
    await expect(video).toHaveAttribute('data-presented', '')
    await expect(video).toHaveAttribute('src', downloadedClip)
    await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeGreaterThan(0.1)
    const stopButton = page.getByRole('button', { name: 'Остановить видео' })
    const locationsLink = page.getByRole('link', { name: 'Найти мойку' })
    const addresses = media.locator('[data-hero-addresses]')
    const map = page.getByRole('region', { name: 'Карта моек' })
    const externalMapLink = map.getByRole('link', { name: 'Открыть в Яндекс Картах' })
    const mapFrame = page.locator('[data-hero-map-frame]')
    await expect(locationsLink).toBeVisible()
    await expect(addresses).toBeHidden()
    await expect(map).toBeHidden()
    await expect(mapFrame).not.toHaveAttribute('src')
    const stage = page.locator('[data-hero-stage]')
    const stageBox = await stage.boundingBox()
    const mediaBox = await media.boundingBox()
    await stopButton.focus()
    await page.evaluate(() => window.scrollTo(0, 350))
    await expect(video).toBeInViewport()
    await expect(video).not.toBeInViewport({ ratio: 1 })
    await expect(stopButton).toBeFocused()
    await letClipEnd(video)
    await expect(stopButton).toHaveCount(0)
    await expect(locationsLink).toBeHidden()
    await expect(addresses).toHaveCSS('animation-name', 'hero-panel-in')
    await expect(map).toHaveCSS('animation-name', 'hero-panel-in')
    const keyframes = await addresses.evaluate((panel) => panel.getAnimations()[0].effect.getKeyframes())
    expect(keyframes.map(({ opacity }) => opacity)).toEqual(['0', '1'])
    await expect(addresses).toHaveCSS('opacity', '1')
    await expect(map).toHaveCSS('opacity', '1')
    await expect(mapFrame.contentFrame().getByText('Карта')).toBeVisible()
    const addressLinks = addresses.getByRole('link')
    await expect(addressLinks).toHaveCount(publishedLocations.length)
    for (const [index, { address }] of publishedLocations.entries()) {
      await expect(addressLinks.nth(index)).toHaveAccessibleName(`На карте: ${location.city}, ${address}`)
    }
    const mapLink = addressLinks.first()
    await expect(mapLink).toBeFocused()
    await expect(mapLink).toBeInViewport({ ratio: 1 })
    await page.evaluate(() => window.scrollTo(0, 0))
    await expectLinkOverMedia(addresses, video)
    await expectLinkOverMedia(map, video)
    const panelBox = await addresses.boundingBox()
    const mapBox = await map.boundingBox()
    expect(panelBox.y - mediaBox.y).toBeLessThan(32)
    expect(panelBox.x).toBeGreaterThan(mediaBox.x + mediaBox.width / 2)
    expect(mapBox.y).toBe(panelBox.y)
    expect(mapBox.x + mapBox.width).toBeLessThan(panelBox.x)
    expect(await media.boundingBox()).toEqual(mediaBox)
    expect(await stage.boundingBox()).toEqual(stageBox)
    const overview = await mapFrame.getAttribute('src')
    const overviewParams = new URL(overview).searchParams
    expect(overviewParams.get('pt')).toBe('55.798394,54.740482~55.94,54.71')
    expect(overviewParams.get('scroll')).toBe('false')
    await expect(externalMapLink).toBeVisible()
    const externalOverview = await externalMapLink.getAttribute('href')
    const externalOverviewUrl = new URL(externalOverview)
    expect(externalOverviewUrl.pathname).toBe('/maps/')
    for (const key of ['ll', 'pt', 'z']) {
      expect(externalOverviewUrl.searchParams.get(key)).toBe(overviewParams.get(key))
    }
    const home = page.url()
    await page.keyboard.press('Enter')
    await expect(mapLink).toHaveAttribute('aria-current', 'location')
    await expect(page).toHaveURL(home)
    const zoomedParams = new URL(await mapFrame.getAttribute('src')).searchParams
    expect(zoomedParams.get('pt')).toBe('55.798394,54.740482')
    expect(zoomedParams.get('ll')).toBe(zoomedParams.get('pt'))
    expect(zoomedParams.get('z')).toBe('16')
    expect(Number(zoomedParams.get('z'))).toBeGreaterThan(Number(overviewParams.get('z')))
    expect(zoomedParams.get('scroll')).toBe('false')
    const locationMapLink = page.locator('#locations').getByRole('link', { name: `На карте: ${location.city}, ${location.address}` })
    await expect(externalMapLink).toHaveAttribute('href', await locationMapLink.getAttribute('href'))
    await addressLinks.last().click()
    const searchParams = new URL(await mapFrame.getAttribute('src')).searchParams
    expect(searchParams.get('mode')).toBe('search')
    expect(searchParams.get('text')).toBe(`${location.city}, ${publishedLocations.at(-1).address}`)
    await expect(mapLink).not.toHaveAttribute('aria-current')
    await map.getByRole('button', { name: 'Все мойки' }).click()
    await expect(mapFrame).toHaveAttribute('src', overview)
    await expect(externalMapLink).toHaveAttribute('href', externalOverview)
    await expect(addressLinks.last()).toBeFocused()

    const viewport = page.viewportSize()
    await mapLink.click()
    for (const control of [
      addressLinks.last(),
      map.getByRole('button', { name: 'Все мойки' }),
      externalMapLink,
      mapFrame.contentFrame().getByRole('button', { name: 'Карта' }),
    ]) {
      await control.focus()
      await expect(control).toBeFocused()
      await page.setViewportSize({ width: 390, height: 260 })
      await expect(addresses).toBeHidden()
      await expect(map).toBeHidden()
      await expect(locationsLink).toBeFocused()
      await page.setViewportSize(viewport)
      await expect(locationsLink).toBeHidden()
      await expect(mapLink).toBeFocused()
    }
    await media.scrollIntoViewIfNeeded()
    await page.keyboard.press('Escape')
    await expect(video).toHaveJSProperty('ended', true)
    await expect(video).toHaveJSProperty('paused', true)
    await expect(video).toHaveAttribute('data-presented', '')
    expect(await video.evaluate((element) => element.duration - element.currentTime)).toBeCloseTo(0)
    await expect(page.getByText('Esc — остановить видео')).toHaveCount(0)

    const homeLink = page.getByRole('banner').getByRole('link', { name: `${brand.name} — главная` })
    await homeLink.focus()
    await page.setViewportSize({ width: 390, height: 260 })
    await expect(locationsLink).toBeVisible()
    await expect(homeLink).toBeFocused()

    await page.setViewportSize({ width: 390, height: 390 })
    await expect(mapLink).toBeVisible()
    await expect(homeLink).toBeFocused()
    await mapLink.focus()
    await page.keyboard.press('Enter')
    const mapHeading = map.getByRole('heading', { name: 'Карта моек' })
    await expect(mapHeading).toBeFocused()
    await map.evaluate((panel) => Promise.all(panel.getAnimations().map((animation) => animation.finished)))
    await expect(mapHeading).toBeInViewport({ ratio: 1 })

    await page.setViewportSize({ width: 390, height: 250 })
    await expect(map).toBeHidden()
    await expect(locationsLink).toBeFocused()
    await expect(locationsLink).toBeInViewport({ ratio: 1 })

    await page.setViewportSize({ width: 910, height: 640 })
    await expect(mapLink).toBeFocused()
    await expect(map).toHaveCSS('position', 'static')
    await page.keyboard.press('Enter')
    await expect(mapHeading).toBeFocused()
    await map.evaluate((panel) => Promise.all(panel.getAnimations().map((animation) => animation.finished)))
    await expect(mapHeading).toBeInViewport({ ratio: 1 })

    await page.setViewportSize({ width: 914, height: 640 })
    await expect(map).toHaveCSS('position', 'absolute')
    await expect(mapHeading).toBeFocused()
    await expect(mapHeading).toBeInViewport({ ratio: 1 })
    assertNoPageErrors()
  })

  test('holds the last frame when the startup deadline runs before the ended listener', async ({ page }) => {
    await setConnection(page)
    await page.addInitScript(() => {
      const setTimeout = window.setTimeout
      let runDeadline
      window.setTimeout = (callback, delay, ...args) => {
        if (delay === 8000) runDeadline = () => callback(...args)
        return setTimeout(callback, delay, ...args)
      }
      // Simulate delayed presentation notifications while the real clip advances.
      document.addEventListener('timeupdate', (event) => {
        if (event.target.matches('[data-hero-video]')) event.stopPropagation()
      }, true)
      document.addEventListener('ended', (event) => {
        if (!event.target.matches('[data-hero-video]')) return
        // Run the queued deadline after the media clock ends, before the app handles the event.
        if (event.target.ended && runDeadline) {
          event.target.setAttribute('data-deadline-ran', '')
          runDeadline()
        }
      }, true)
    })
    await page.goto('/')
    const video = page.locator('[data-hero-video]')
    await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeGreaterThan(0.1)
    await expect(video).not.toHaveAttribute('data-presented')
    await letClipEnd(video)
    await expect(video).toHaveAttribute('data-deadline-ran', '')
    await expect(video).toHaveAttribute('src', downloadedClip)
    await expect(video).toHaveAttribute('data-presented', '')
    await expect(page.getByRole('button', { name: 'Остановить видео' })).toHaveCount(0)
  })

  test('pauses when the hero video reaches the viewport edge and resumes when visible', async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 700 })
    await setConnection(page)
    await page.goto('/')

    const video = page.locator('[data-hero-video]')
    await expect(video).toHaveAttribute('data-presented', '')
    await expect(video).toHaveJSProperty('paused', false)

    await scrollHeroToViewportEdge(video)
    await expect(video).toHaveJSProperty('paused', true)
    const pausedAt = await video.evaluate((element) => element.currentTime)
    expect(pausedAt).toBeGreaterThan(0)

    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(video).toHaveJSProperty('paused', false)
    await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeGreaterThan(pausedAt)
  })

  test('restores the poster on Escape and leaves playback stopped', async ({ page }) => {
    await setConnection(page)
    await page.goto('/')
    const video = page.locator('[data-hero-video]')
    await expect(video).toHaveAttribute('data-presented', '')
    await page.keyboard.press('Escape')
    await page.locator('#locations').scrollIntoViewIfNeeded()
    await page.locator('[data-hero-stage]').scrollIntoViewIfNeeded()
    await expect(video).not.toHaveAttribute('src')
  })

  for (const key of ['Enter', 'Space']) {
    test(`stops playback on ${key} and moves focus to the locations link`, async ({ page, browserName }) => {
      await setConnection(page)
      await page.goto('/')
      const video = page.locator('[data-hero-video]')
      await expect(video).toHaveAttribute('data-presented', '')
      const stopButton = page.getByRole('button', { name: 'Остановить видео' })
      const locationsLink = page.getByRole('link', { name: 'Найти мойку' })
      const readVisibleLabel = () => stopButton.evaluate((button) => getComputedStyle(button, '::after').content)
      expect(await readVisibleLabel()).toBe('none')
      await focusStopWithKeyboard(page, browserName, locationsLink)
      await expect(stopButton).toBeFocused()
      await expect(stopButton).toHaveCSS('outline-style', 'solid')
      expect(await readVisibleLabel()).toBe('"Остановить видео"')
      await page.keyboard.press(key)
      await expect(video).toHaveJSProperty('paused', true)
      await expect(video).toHaveAttribute('data-presented', '')
      await expect(stopButton).toHaveCount(0)
      await expect(locationsLink).toBeFocused()
    })
  }

  for (const viewport of [{ width: 1000, height: 190 }, { width: 390, height: 214 }]) {
    test(`keeps the keyboard stop label in its gap at ${viewport.width} × ${viewport.height}`, async ({ page, browserName }) => {
      await page.setViewportSize(viewport)
      await setConnection(page)
      await page.goto('/')
      await expect(page.locator('[data-hero-video]')).toHaveAttribute('data-presented', '')
      const stopButton = page.getByRole('button', { name: 'Остановить видео' })
      const locationsLink = page.getByRole('link', { name: 'Найти мойку' })
      const labelContent = () => stopButton.evaluate((button) => getComputedStyle(button, '::after').content)
      expect(await labelContent()).toBe('none')
      await focusStopWithKeyboard(page, browserName, locationsLink)
      await expect(stopButton).toBeFocused()
      expect(await labelContent()).toBe('"Остановить видео"')
      await expect(locationsLink).toBeInViewport({ ratio: 1 })

      const headerLink = page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('link', { name: 'Как помыть' })
      const headerBox = await page.locator('.site-header').boundingBox()
      const locationsBox = await locationsLink.boundingBox()
      const label = await stopButton.evaluate((button) => {
        const { left, width, bottom, height } = button.getBoundingClientRect()
        const labelBottom = bottom + parseFloat(getComputedStyle(button, '::after').height)
        const center = left + width / 2
        return {
          top: bottom,
          bottom: labelBottom,
          mediaHeight: height,
          receivesPointer: [bottom + 1, labelBottom - 1].every((y) => document.elementFromPoint(center, y) === button),
        }
      })
      expect(label.mediaHeight).toBeGreaterThan(0)
      expect(label.mediaHeight).toBeLessThan(10)
      expect(label.receivesPointer).toBe(true)
      expect(label.top).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)
      expect(label.bottom).toBeLessThanOrEqual(locationsBox.y)
      await headerLink.click({ trial: true })
      await locationsLink.click({ trial: true, position: { x: locationsBox.width - 30, y: 5 } })
    })
  }

  test('keeps the location action available at 390 × 201 with collapsed media', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 201 })
    await setConnection(page)
    await page.goto('/')
    await expect(page.locator('[data-hero-video]')).toHaveCSS('height', '0px')
    await expect(page.getByRole('button', { name: 'Остановить видео' })).toHaveCount(0)
    const locationsLink = page.getByRole('link', { name: 'Найти мойку' })
    await expect(locationsLink).toBeInViewport({ ratio: 1 })
    const locationsBox = await locationsLink.boundingBox()
    await locationsLink.click({ trial: true, position: { x: locationsBox.width - 30, y: 5 } })
  })

  test('requests playback automatically once the video metadata arrives', async ({ page }) => {
    await setConnection(page)
    await page.clock.install()
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function () {
        if (this.readyState < HTMLMediaElement.HAVE_METADATA) {
          this.setAttribute('data-played-before-metadata', '')
          return Promise.reject(new DOMException('Metadata unavailable', 'NotAllowedError'))
        }
        return play.call(this)
      }
    })
    const releaseClip = Promise.withResolvers()
    await page.route(clipUrl, async (route) => {
      await releaseClip.promise
      await route.continue()
    })
    const video = page.locator('[data-hero-video]')
    try {
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      const progress = page.getByRole('progressbar', { name: 'Загрузка видео' })
      await expect(progress).toBeVisible()
      await expect(video).not.toHaveAttribute('autoplay')
      await page.clock.fastForward(9000)
      await expect(progress).toBeVisible()
      await expect(video).not.toHaveAttribute('src')
      await expect(video).not.toHaveAttribute('data-played-before-metadata')
    } finally {
      releaseClip.resolve()
    }
    await expect(video).toHaveAttribute('data-presented', '')
    await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeGreaterThan(0.1)
  })

  test('keeps the poster inside the hero and the location link visible during autoplay denial', async ({ page }) => {
    await page.setViewportSize({ width: 1512, height: 859 })
    await setConnection(page)
    await page.addInitScript(() => {
      HTMLMediaElement.prototype.play = () => new Promise((resolve, reject) => {
        window.rejectHeroPlayback = () => reject(new DOMException('Autoplay blocked', 'NotAllowedError'))
      })
    })
    await page.goto('/')
    const stage = page.locator('[data-hero-stage]')
    const media = stage.locator('[data-hero-media]')
    const video = stage.locator('video')
    const picture = stage.locator('picture')
    const image = picture.locator('img')
    const locationsLink = stage.getByRole('link', { name: 'Найти мойку' })
    await expect(video).toHaveAttribute('src')
    await expect.poll(() => page.evaluate(() => typeof window.rejectHeroPlayback)).toBe('function')
    expect(await image.boundingBox()).toEqual(await media.boundingBox())
    expect(await video.boundingBox()).toEqual(await media.boundingBox())
    await expect(picture).toHaveCSS('z-index', '1')
    await expect(video).toHaveCSS('z-index', '0')
    await expectLinkOverMedia(locationsLink, media)
    await expect(video).not.toHaveAttribute('data-presented')
    await page.evaluate(() => window.rejectHeroPlayback())
    await expect(video).not.toHaveAttribute('src')
    await expect(image).toBeVisible()
    await expect(stage.getByRole('button')).toHaveCount(0)
    await expect(stage).not.toHaveAttribute('tabindex')
    await locationsLink.click()
    await expect(page).toHaveURL(/#locations$/)
  })

  test('keeps the poster through a failed video request and a reduced-motion preference', async ({ page }) => {
    await setConnection(page)
    await page.route((url) => url.pathname === '/', async (route) => {
      const response = await route.fetch()
      const body = (await response.text()).replaceAll(
        /data-(wide|uhd)-src="[^"]+"/g, 'data-$1-src="/missing-hero-clip.mp4"',
      )
      await route.fulfill({ response, body })
    })
    const failedClip = page.waitForResponse('**/missing-hero-clip.mp4')
    await page.goto('/')
    const video = page.locator('[data-hero-video]')
    expect((await failedClip).status()).toBe(404)
    await expect(page.getByRole('progressbar', { name: 'Загрузка видео' })).toBeHidden()
    await expect(video).not.toHaveAttribute('src')
    await expect(page.locator('[data-hero-media] img')).toBeVisible()

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.reload()
    await expect(video).not.toHaveAttribute('src')
    await expect(page.getByRole('button', { name: 'Остановить видео' })).toHaveCount(0)
    await page.locator('[data-hero-stage]').getByRole('link', { name: 'Найти мойку' }).click()
    await expect(page).toHaveURL(/#locations$/)
  })
})

test('signs in, persists a draft, publishes it, and signs out', async ({ page, request }) => {
  const assertNoPageErrors = checkPageErrors(page)
  await page.goto('/admin')
  await expect(page).toHaveTitle(/Панель управления/)
  await expect(page.getByRole('heading', { name: 'Вход в панель управления' })).toBeVisible()

  await page.getByLabel('Логин').fill(credentials.username)
  await page.getByLabel('Пароль').fill('неверный пароль')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Неверный логин или пароль.' })).toBeVisible()
  await expect(page.getByLabel('Пароль')).toHaveValue('')
  await signIn(page)

  const draftTitle = 'Мойка из браузерного теста'
  const dialog = page.getByRole('dialog')
  const add = page.getByRole('button', { name: 'Добавить адрес' })
  await add.click()
  await expect(dialog.getByRole('heading')).toBeFocused()
  await fillLocation(dialog, draftTitle)
  await dialog.getByLabel('Координаты').fill('54.740482, 999')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await expect(dialog.getByRole('alert').filter({ hasText: 'Введите широту и долготу' })).toBeVisible()
  await dialog.getByLabel('Координаты').fill('54.740482, 55.798394')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByRole('status')).toHaveText('Черновик сохранён.')
  await expect(add).toBeFocused()
  const home = await request.get('/')
  await expect(home).toBeOK()
  const draftHtml = await home.text()
  expect(draftHtml).not.toContain(draftTitle)
  expect(draftHtml).not.toContain('map-widget')

  await page.reload()
  const row = page.getByRole('row').filter({ hasText: draftTitle })
  await expect(row).toContainText('Черновик')
  await row.getByRole('button', { name: 'Редактировать: ' + draftTitle }).click()
  await expect(dialog.getByLabel('Часы работы')).toHaveValue(location.hours)
  await expect(dialog.getByLabel('Координаты')).toHaveValue('54.740482, 55.798394')
  await dialog.getByRole('checkbox', { name: 'Показывать на сайте' }).check()
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByRole('status')).toHaveText('Запись опубликована.')
  await expect(row).toContainText('Опубликовано')

  await page.getByRole('tab', { name: 'Программы' }).click()
  await expect(page.getByRole('tabpanel')).toContainText('Активная пена')
  await expect(page.getByRole('tabpanel').getByRole('row').filter({ hasText: 'Сушка' })).toBeVisible()
  await page.getByRole('button', { name: 'Выйти' }).click()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Вход в панель управления' })).toBeVisible()

  await page.route('https://yandex.ru/map-widget/**', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<p>Карта</p>' }))
  await page.goto('/#locations')
  const published = page.locator('#locations').getByRole('listitem').filter({ hasText: draftTitle })
  await expect(published).toContainText(location.hours)
  const map = await published.getByRole('link', { name: /На карте/ }).getAttribute('href')
  expect(new URL(map).searchParams.get('pt')).toBe('55.798394,54.740482')
  const frame = page.locator('iframe[title="Адреса моек на Яндекс Картах"]')
  await frame.scrollIntoViewIfNeeded()
  await expect(frame.contentFrame().getByText('Карта')).toBeVisible()
  const widgetUrl = new URL(await frame.getAttribute('src'))
  expect(widgetUrl.origin).toBe('https://yandex.ru')
  expect(widgetUrl.searchParams.get('pt')).toBe('55.798394,54.740482')
  assertNoPageErrors()
})

test('saves footer details in admin and renders them on mobile without JavaScript', async ({ page, browser, baseURL }) => {
  const assertNoPageErrors = checkPageErrors(page)
  await page.addInitScript(() => { delete String.prototype.isWellFormed })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin')
  await signIn(page)
  const tab = page.getByRole('tab', { name: 'Реквизиты' })
  await tab.click()
  const panel = page.getByRole('tabpanel', { name: 'Реквизиты' })
  const name = 'ООО «Тестовая мойка 🚗»'
  const address = '450000, Республика Башкортостан, г. Уфа, ул. Тестовая, д. 1'
  const inn = '012345678901'
  const kpp = '0123A5001'
  const ogrn = '012345678901234'
  const innField = panel.getByLabel('ИНН', { exact: true })
  const kppField = panel.getByLabel('КПП')
  const ogrnField = panel.getByLabel('ОГРН / ОГРНИП')
  const addressField = panel.getByLabel('Юридический адрес')
  const save = panel.getByRole('button', { name: 'Сохранить', exact: true })
  await panel.getByLabel('Название компании').fill(name)
  await innField.fill('01234567890')
  await kppField.fill('0123А5001')
  await ogrnField.fill('01234567890123')
  await expect(innField).toHaveAccessibleDescription('Введите 10 или 12 цифр.')
  await expect(kppField).toHaveAccessibleDescription(/заглавные латинские буквы/)
  await expect(ogrnField).toHaveAccessibleDescription('Введите 13 или 15 цифр.')
  await expect(save).toBeDisabled()

  await innField.fill('')
  await page.keyboard.insertText(` ${inn} `)
  await expect(innField).toHaveValue(` ${inn} `)
  await kppField.fill(kpp)
  await ogrnField.fill(ogrn)
  await addressField.fill(address)
  await save.click()
  await expect(panel.getByRole('status')).toHaveText('Реквизиты сохранены.')
  await page.reload()
  await tab.click()
  await expect(panel.getByLabel('Название компании')).toHaveValue(name)
  await expect(addressField).toHaveValue(address)
  await expect(innField).toHaveValue(inn)

  const overlongAddress = `${address}, ${'корпус 123, '.repeat(24)}офис 42`
  await addressField.fill('')
  await page.keyboard.insertText(overlongAddress)
  await expect(addressField).toHaveValue(overlongAddress)
  await expect(addressField).toHaveAccessibleDescription('Допустимо не более 320 символов.')
  await expect(save).toBeDisabled()
  assertNoPageErrors()

  const publicPage = await browser.newPage({ baseURL, javaScriptEnabled: false, viewport: { width: 320, height: 844 } })
  try {
    await publicPage.goto('/')
    const footer = publicPage.getByRole('contentinfo')
    await expect(footer.getByText(name)).toBeVisible()
    await expect(footer.getByText(inn, { exact: true })).toBeVisible()
    await expect(footer.getByText(kpp)).toBeVisible()
    await expect(footer.getByText(ogrn)).toBeVisible()
    await expect(footer.getByText(address)).toBeVisible()
    await expect(footer.getByText('офис 42', { exact: false })).toHaveCount(0)
    expect(await footer.evaluate((element) => element.scrollWidth)).toBe(320)
    await footer.getByRole('link', { name: 'Частые вопросы' }).click()
    await expect(publicPage).toHaveURL(/#faq$/)
  } finally {
    await publicPage.close()
  }
})

test('keeps unsaved company details across tabs and clears them on sign-out', async ({ page }) => {
  const assertNoPageErrors = checkPageErrors(page)
  const endpoint = '/admin/api/company'
  let loads = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === endpoint && request.method() === 'GET') loads++
  })

  await page.goto('/admin')
  await signIn(page)
  expect(loads).toBe(0)
  const tab = page.getByRole('tab', { name: 'Реквизиты' })
  const panel = page.getByRole('tabpanel', { name: 'Реквизиты' })
  const name = panel.getByLabel('Название компании')
  const save = panel.getByRole('button', { name: 'Сохранить', exact: true })
  const conflict = panel.getByRole('alert').filter({ hasText: 'Реквизиты уже изменились.' })
  const reset = conflict.getByRole('button', { name: 'Сбросить правки' })
  const draftName = 'ООО «Мой черновик»'
  const savedName = 'ООО «Другая мойка»'
  await tab.click()
  await name.fill(draftName)
  expect(loads).toBe(1)

  const headers = { [adminRequestHeader]: '1' }
  const current = await page.request.get(endpoint, { headers })
  await expect(current).toBeOK()
  const changed = await page.request.put(endpoint, { headers, data: { ...await current.json(), name: savedName } })
  await expect(changed).toBeOK()
  await save.press('Enter')
  await expect(conflict).toBeVisible()
  await expect(reset).toBeFocused()

  for (const section of ['Адреса', 'Программы']) {
    await page.getByRole('tab', { name: section, exact: true }).click()
    await expect(page.getByRole('tabpanel', { name: section })).toBeVisible()
    await expect(panel).toBeHidden()
    await tab.click()
    await expect(name).toHaveValue(draftName)
    await expect(conflict).toBeVisible()
    await expect(save).toBeDisabled()
    expect(loads).toBe(1)
  }

  await page.setViewportSize({ width: 320, height: 844 })
  const session = await page.context().newCDPSession(page)
  await session.send('Page.setFontSizes', { fontSizes: { standard: 32 } })
  await expect(page.locator('html')).toHaveCSS('font-size', '32px')
  await expect(reset).toHaveAccessibleDescription('Сброс заменит ваши правки сохранёнными реквизитами.')
  await expect(name).toBeEditable()
  await reset.scrollIntoViewIfNeeded()
  await expect(reset).toBeInViewport({ ratio: 1 })
  expect(await reset.evaluate((button) => {
    const bounds = button.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(button)
    return Array.from(range.getClientRects()).every(({ left, top, right, bottom }) => (
      left >= bounds.left && top >= bounds.top && right <= bounds.right && bottom <= bounds.bottom
    ))
  })).toBe(true)
  await reset.press('Enter')
  await expect(name).toHaveValue(savedName)
  await expect(name).toBeFocused()
  await expect(save).toBeEnabled()
  expect(loads).toBe(2)

  await name.fill(draftName)
  await page.getByRole('tab', { name: 'Адреса', exact: true }).click()
  await page.getByRole('button', { name: 'Выйти' }).click()
  await signIn(page)
  expect(loads).toBe(2)
  await tab.click()
  await expect(name).toHaveValue(savedName)
  expect(loads).toBe(3)
  assertNoPageErrors()
})

test('reconciles a committed create after losing the response and reloading', async ({ page }) => {
  await page.goto('/admin')
  await signIn(page)

  const title = 'Запись с прерванным ответом'
  await page.route('**/admin/api/content/locations', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const response = await route.fetch()
    expect(response.status()).toBe(201)
    expect(await route.request().headerValue(idempotencyHeader)).toMatch(/^[\da-f-]{36}$/i)
    await route.abort('connectionreset')
  })

  await page.getByRole('button', { name: 'Добавить адрес' }).click()
  const dialog = page.getByRole('dialog')
  await fillLocation(dialog, title)
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await expect(dialog.getByRole('alert').filter({ hasText: 'Не удалось связаться с сервером' })).toBeVisible()

  await page.reload()
  await expect(page.getByRole('status')).toHaveText('Добавленная запись найдена в списке.')
  await expect(page.getByRole('row').filter({ hasText: title })).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Добавить адрес' })).toBeEnabled()
})

test('restores the form and reuses its create key when a request never reached the server', async ({ page }) => {
  await page.goto('/admin')
  await signIn(page)
  const title = 'Адрес после повторной отправки'
  const coordinates = '54.740482, 55.798394'
  let key
  await page.route('**/admin/api/content/locations', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    expect(route.request().postDataJSON().coordinates).toBe(coordinates)
    const requestKey = await route.request().headerValue(idempotencyHeader)
    if (key) {
      expect(requestKey).toBe(key)
      await route.continue()
    } else {
      expect(requestKey).toMatch(/^[\da-f-]{36}$/i)
      key = requestKey
      await route.abort('connectionreset')
    }
  })

  const dialog = page.getByRole('dialog')
  const save = dialog.getByRole('button', { name: 'Сохранить' })
  await page.getByRole('button', { name: 'Добавить адрес' }).click()
  await fillLocation(dialog, title)
  await dialog.getByLabel('Координаты').fill(coordinates)
  await save.click()
  await expect(dialog.getByRole('alert').filter({ hasText: 'Не удалось связаться с сервером' })).toBeVisible()

  await page.reload()
  await page.getByRole('button', { name: 'Продолжить добавление' }).click()
  await expect(dialog.getByLabel('Название')).toHaveValue(title)
  await expect(dialog.getByLabel('Координаты')).toHaveValue(coordinates)
  await save.click()
  await expect(page.getByRole('status')).toHaveText('Черновик сохранён.')
  await expect(page.getByRole('row').filter({ hasText: title })).toHaveCount(1)
})
