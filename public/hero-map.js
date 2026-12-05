export function connectHeroMap(stage, addresses) {
  const panel = stage.querySelector('[data-hero-map]')
  if (!panel) return

  const map = panel.querySelector('[data-hero-map-frame]')
  const heading = panel.querySelector('h2')
  const overview = panel.dataset.overviewSrc
  const reset = panel.querySelector('[data-hero-map-overview]')
  const externalLink = panel.querySelector('[data-hero-map-link]')
  const overviewLink = externalLink.href
  const overviewTitle = map.title
  let selected

  function select(address) {
    selected?.removeAttribute('aria-current')
    selected = address
    selected?.setAttribute('aria-current', 'location')
    const source = selected?.dataset.mapSrc ?? overview
    if (map.getAttribute('src') !== source) map.src = source
    map.title = selected?.getAttribute('aria-label') ?? overviewTitle
    externalLink.href = selected?.href ?? overviewLink
    reset.hidden = !selected || !overview
  }

  addresses.addEventListener('click', (event) => {
    const address = event.target.closest('a[data-map-src]')
    if (!address || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    select(address)
    if (event.detail === 0 && getComputedStyle(panel).position !== 'absolute') {
      heading.focus({ preventScroll: true })
      heading.scrollIntoView({ block: 'start' })
    } else {
      panel.scrollIntoView({ block: 'nearest' })
    }
  })

  reset.addEventListener('click', () => {
    const previous = selected
    select(null)
    previous.focus()
  })

  return (visible) => {
    if (visible && !map.hasAttribute('src')) select(overview ? null : addresses.querySelector('a'))
    panel.hidden = !visible
  }
}
