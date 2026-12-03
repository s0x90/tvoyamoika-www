const map = document.querySelector('[data-locations-map]')
const button = map.querySelector('button')
const frame = map.querySelector('template').content.firstElementChild

button.addEventListener('click', () => {
  map.replaceChildren(frame)
  frame.focus({ preventScroll: true })
}, { once: true })
map.hidden = false
