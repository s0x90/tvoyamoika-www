const pendingInPage = new Map()
const storageKey = (collection) => 'tvoyamoika.admin.pending-create.v1.' + collection

export function readPendingCreation(collection) {
  if (pendingInPage.has(collection)) return pendingInPage.get(collection)
  try {
    const previous = JSON.parse(sessionStorage.getItem(storageKey(collection)))
    if (typeof previous?.key === 'string' && previous.body && typeof previous.body === 'object') {
      pendingInPage.set(collection, previous)
      return previous
    }
  } catch {
    // The current page can still retry when session storage is unavailable.
  }
  return null
}

export function writePendingCreation(collection, pending) {
  pendingInPage.set(collection, pending)
  try {
    if (pending) sessionStorage.setItem(storageKey(collection), JSON.stringify(pending))
    else sessionStorage.removeItem(storageKey(collection))
  } catch {
    // Browsers can disable storage without disabling the running editor.
  }
}
