// The standard behaviours (draft -01, Section 7.2 and behaviors/), with the reader's own code: PageKeep's offline modules as the viewer vendors them
// (vendor/pagekeep-offline), run by the viewer with what their contracts ask that the modules do not do by themselves. A file's own `_wsnp/` scripts never
// run; that a document loads one only says that it wants the behaviours.

/** Whether a document has a `script` whose `src` leads to a file under `_wsnp/` of its own snapshot. */
export function loadsFormatScript(host, files) {
  return Array.from(document.querySelectorAll('script[src]')).some((script) => {
    try {
      const url = new URL(script.getAttribute('src'), document.baseURI)
      return url.protocol === 'wsnp:' && url.host === host && files.includes(decodeURIComponent(url.pathname.slice(1)))
    } catch {
      return false
    }
  })
}

/** The recorded data of a behaviour (JSON in a `script`, by id), or null when it is not there or is not an object. */
function recorded(id) {
  try {
    const value = JSON.parse(document.getElementById(id).textContent)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

// What the contracts allow of the recorded data: the rest is taken out before the module reads it.
function sanitiseData() {
  const sliders = recorded('snap-sliders')
  if (sliders) {
    const ALLOWED = ['class', 'style', 'hidden', 'aria-hidden', 'aria-current', 'aria-selected', 'aria-disabled', 'disabled', 'tabindex']
    for (const slider of Object.values(sliders)) {
      if (Array.isArray(slider?.attrs)) slider.attrs = slider.attrs.map((name) => (ALLOWED.includes(name) ? name : 'data-snap-ignored'))
    }
    document.getElementById('snap-sliders').textContent = JSON.stringify(sliders)
  }
  const sequence = recorded('snap-sequence')
  if (sequence) {
    sequence.pictureSides = sequence.pictureSides === true
    sequence.pictureStep = sequence.pictureStep === 1 || sequence.pictureStep === -1 ? sequence.pictureStep : 0
    document.getElementById('snap-sequence').textContent = JSON.stringify(sequence)
  }
}

/** `choices` turns `aria-checked` of an element with a role before reading it; the module does so for check boxes and switches, not for radio buttons. */
function turnRadios() {
  document.addEventListener('click', (event) => {
    const option = event.target.closest?.('[role="radio"]')
    if (!option) return
    const group = option.closest('[role="radiogroup"]') || option.parentElement
    for (const other of group.querySelectorAll('[role="radio"]')) other.setAttribute('aria-checked', String(other === option))
  }, true)
}

/** `sequence` with `pictureSides`: a link around the picture that is not one of the pages' is not followed, wherever it points. */
function keepPictureLink() {
  if (!recorded('snap-sequence')?.pictureSides) return
  document.addEventListener('click', (event) => {
    const picture = document.querySelector('[data-snap-sequence]')
    const link = event.target.closest?.('a[href], area[href]')
    if (!picture || !link || !link.contains(picture) || link.hasAttribute('data-snap-seq-page')) return
    event.preventDefault()
    // From the keyboard there is no side: it goes on, which the module does for a click on the picture that has none.
    if (event.detail === 0 && event.target === link) picture.click()
  }, true)
}

/**
 * Runs `disclosure` or `tabs`, which come after the others: a click another behaviour has taken is not theirs, and neither is the fragment of a link that
 * is itself a control or a tab (following it would open and at once close what the control opens).
 */
function runAfter(taken, module) {
  const add = document.addEventListener
  document.addEventListener = function (type, listener, capture) {
    const wrapped = (event) => {
      if (taken.has(event)) return
      if (capture === true && event.target.closest?.('a[href^="#"]')?.matches('[aria-expanded], [role="tab"]')) return
      listener.call(this, event)
    }
    add.call(this, type, type === 'click' ? wrapped : listener, capture)
  }
  try {
    module.run()
  } finally {
    delete document.addEventListener
  }
}

export function runBehaviours({ host, files }, modules) {
  if (!loadsFormatScript(host, files)) return
  // Which of them the page needs, as PageKeep decided it when it saved the page (the splitter's test depends on the order of attributes: it always runs).
  const html = document.documentElement.outerHTML
  // Ahead: the ones that take a click first, in the capture phase. `disclosure` and `tabs` come after them.
  const FIRST = ['choices', 'toggles', 'modal', 'lightbox', 'pager', 'slider', 'sequence']
  const LATER = ['disclosure', 'tabs']
  const wanted = (name) => modules.filter((m) => m.name === name && (name === 'splitter' || m.needed(html)))
  const attempt = (name, run) => {
    try {
      run()
    } catch (error) {
      console.warn(`The behaviour "${name}" could not start: ${error}`)
    }
  }

  sanitiseData()
  for (const module of FIRST.flatMap(wanted)) {
    if (module.name === 'choices') {
      if (!recorded('snap-choices')) continue
      turnRadios()
    }
    attempt(module.name, module.run)
    if (module.name === 'sequence') keepPictureLink()
  }
  const taken = new WeakSet()
  document.addEventListener('click', (event) => { if (event.defaultPrevented) taken.add(event) }, true)
  for (const module of LATER.flatMap(wanted)) attempt(module.name, () => runAfter(taken, module))
  for (const module of modules.filter((m) => !FIRST.includes(m.name) && !LATER.includes(m.name)).flatMap((m) => wanted(m.name))) attempt(module.name, module.run)
}
