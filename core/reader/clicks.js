// Which link the user clicked last, for the main process: a web address goes to the browser only when it is the one of a link the user clicked, never
// because the page went there by itself (draft -01, Section 10). Run after the basic actions, which keep a click that applies them from following a link.

export function recordClicks() {
  let clicked = null
  addEventListener('click', (event) => {
    if (!event.isTrusted) return
    const link = event.composedPath().find((node) => node instanceof Element && (node.localName === 'a' || node.localName === 'area'))
    if (!link) return
    const href = link.getAttribute('href') ?? link.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
    if (href === null) return
    try {
      clicked = { url: new URL(href, document.baseURI).href, at: performance.now() }
    } catch {
      clicked = null
    }
  }, true)
  // A link that could not lead anywhere keeps the page as it is: the browser would put an error page in its place. From a page, a web or mail address
  // goes on to the main process; from a frame written in a page, the page's policy would refuse even that. Last, so that the behaviours decide first.
  addEventListener('click', (event) => {
    if (event.defaultPrevented) return
    const link = event.composedPath().find((node) => node instanceof Element && (node.localName === 'a' || node.localName === 'area'))
    const href = link?.getAttribute('href') ?? link?.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
    if (typeof href !== 'string' || !URL.canParse(href, document.baseURI)) return
    const { protocol } = new URL(href, document.baseURI)
    if (protocol === 'wsnp:' || protocol === 'about:') return
    const nested = location.protocol === 'about:'
    if (nested || !['http:', 'https:', 'mailto:'].includes(protocol)) event.preventDefault()
  })
  // Asked once per navigation: what it answers is spent.
  Object.defineProperty(window, '__wsnpClicked', {
    value: () => {
      const last = clicked
      clicked = null
      return last && performance.now() - last.at < 2000 ? last.url : null
    },
  })
}
