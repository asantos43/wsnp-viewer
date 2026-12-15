// The basic actions of WSNP (draft -01, Section 7.3), with the reader's own code: an element says in `data-wsnp-click` what a click on it changes in what
// is shown. Plain script, run in each document of a snapshot (core/reader/script.ts puts it together): nothing of the file runs, only this.
//
// Elements and the document are reached through the prototypes of the platform: a page can name its own elements so that `form.children` or
// `document.body` give something else, and a list of actions must never be left half applied by that.

/** The only white space that separates the parts of a list (the five characters of HTML; U+00A0, U+FEFF and the like are not). */
const SEPARATOR = /[\t\n\f\r ]+/
/** A name: any Unicode scalar value but ";", a control character and white space. */
const NAME = /^[^;\p{Cc}\p{White_Space}\p{Cs}]+$/u
/** Each action and what it takes. */
const ACTIONS = new Map([
  ['show', ['target']],
  ['hide', ['target']],
  ['toggle', ['target']],
  ['toggle-class', ['name', 'target']],
  ['add-class', ['name', 'target']],
  ['remove-class', ['name', 'target']],
  ['next', ['target']],
  ['previous', ['target']],
  ['swap', ['target', 'target']],
])

/** The list a value writes, or null when it does not match the syntax. */
export function parseActions(value) {
  const parts = value.split(';')
  // (One ";" may end the list.)
  if (parts.length > 1 && !parts[parts.length - 1].split(SEPARATOR).some(Boolean)) parts.pop()
  const list = []
  for (const part of parts) {
    const [verb, ...args] = part.split(SEPARATOR).filter(Boolean)
    const takes = ACTIONS.get(verb)
    if (!takes || args.length !== takes.length) return null
    const action = { verb, name: null, targets: [] }
    for (let i = 0; i < takes.length; i++) {
      if (takes[i] === 'name') {
        if (!NAME.test(args[i])) return null
        action.name = args[i]
      } else {
        if (args[i][0] !== '#' || !NAME.test(args[i].slice(1))) return null
        action.targets.push(args[i].slice(1))
      }
    }
    list.push(action)
  }
  return list
}

export function installActions() {
  const ATTRIBUTE = 'data-wsnp-click'
  const HTML = 'http://www.w3.org/1999/xhtml'
  const XLINK = 'http://www.w3.org/1999/xlink'
  const of = (node, name) => Reflect.get(Element.prototype, name, node)
  const call = (node, name, ...args) => of(node, name).apply(node, args)
  const ofDocument = (name) => Reflect.get(Document.prototype, name, document)
  const byId = (id) => ofDocument('getElementById').call(document, id)
  const contains = (node, other) => Node.prototype.contains.call(node, other)
  const has = (el, name) => call(el, 'hasAttribute', name)
  const get = (el, name) => call(el, 'getAttribute', name)
  const tag = (el) => of(el, 'localName')
  const isHtml = (el) => of(el, 'namespaceURI') === HTML
  const isLink = (el) => (tag(el) === 'a' || tag(el) === 'area') && (has(el, 'href') || call(el, 'hasAttributeNS', XLINK, 'href'))

  // --- What a click activates, and what it would otherwise do ---

  const CONTROLS = new Set(['button', 'input', 'select', 'textarea', 'label', 'summary'])
  const activates = (el) => has(el, ATTRIBUTE) || isLink(el) || (isHtml(el) && CONTROLS.has(tag(el)))
  const submitsOrResets = (el) => {
    if (el instanceof HTMLButtonElement) return Reflect.get(HTMLButtonElement.prototype, 'type', el) !== 'button' && Reflect.get(HTMLButtonElement.prototype, 'form', el) !== null
    if (el instanceof HTMLInputElement) return ['submit', 'reset', 'image'].includes(el.type) && el.form !== null
    return false
  }

  // --- Applying a list ---

  /** The elements each action is about, or null when any of them cannot be applied: a list is never half applied. */
  const resolve = (list) => {
    if (!list) return null
    const steps = []
    for (const action of list) {
      const elements = action.targets.map(byId)
      if (elements.some((el) => !el)) return null
      if (action.verb === 'swap') {
        const [region, template] = elements
        const body = ofDocument('body')
        if (!body || region === body || !contains(body, region) || ['script', 'style', 'template'].includes(tag(region))) return null
        if (!(template instanceof HTMLTemplateElement) || contains(region, template)) return null
      }
      steps.push({ ...action, elements })
    }
    return steps
  }

  /** Makes a copy of a recorded fragment inert, before it enters the document. */
  const inert = (root) => {
    const REMOVED = new Set(['script', 'base', 'meta', 'object', 'embed'])
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (REMOVED.has(tag(el))) {
        call(el, 'remove')
        continue
      }
      for (const name of call(el, 'getAttributeNames')) if (/^on/i.test(name)) call(el, 'removeAttribute', name)
      if (el instanceof HTMLTemplateElement) inert(Reflect.get(HTMLTemplateElement.prototype, 'content', el))
      if (of(el, 'shadowRoot')) inert(of(el, 'shadowRoot'))
    }
  }

  const swap = (region, template) => {
    const copy = Reflect.get(HTMLTemplateElement.prototype, 'content', template).cloneNode(true)
    inert(copy)
    const active = ofDocument('activeElement')
    const focused = active && active !== region && contains(region, active) ? get(active, 'id') : null
    call(region, 'replaceChildren', copy)
    scan(region)
    const again = focused ? byId(focused) : null
    if (again && contains(region, again)) again.focus?.({ preventScroll: true })
  }

  const apply = (steps) => {
    const touched = new Set()
    const hide = (el, hidden) => {
      if (has(el, 'hidden') === hidden) return
      if (hidden) call(el, 'setAttribute', 'hidden', '')
      else call(el, 'removeAttribute', 'hidden')
      touched.add(el)
    }
    for (const { verb, name, elements } of steps) {
      const [target] = elements
      if (verb === 'show') hide(target, false)
      else if (verb === 'hide') hide(target, true)
      else if (verb === 'toggle') hide(target, !has(target, 'hidden'))
      else if (verb === 'toggle-class') of(target, 'classList').toggle(name)
      else if (verb === 'add-class') of(target, 'classList').add(name)
      else if (verb === 'remove-class') of(target, 'classList').remove(name)
      else if (verb === 'swap') swap(target, elements[1])
      else {
        const items = Array.from(of(target, 'children')).filter((el) => !['script', 'style', 'template'].includes(tag(el)))
        const at = items.findIndex((el) => !has(el, 'hidden'))
        const to = at < 0 ? (verb === 'next' ? 0 : items.length - 1) : at + (verb === 'next' ? 1 : -1)
        if (items[to]) items.forEach((item, i) => hide(item, i !== to))
      }
    }
    // The controls that say whether they show one of these say it anew.
    if (!touched.size) return
    const controls = Array.from(ofDocument('querySelectorAll').call(document, `[${ATTRIBUTE}][aria-expanded][aria-controls]`))
    for (const el of touched) {
      const id = get(el, 'id')
      if (!id) continue
      for (const control of controls) if (get(control, 'aria-controls') === id) call(control, 'setAttribute', 'aria-expanded', String(!has(el, 'hidden')))
    }
  }

  // --- Clicks ---

  // The control a click has spent: the `change` of a check box that applied actions, and the click a label passes on to its control,
  // are part of that click, which belongs to no behaviour.
  let spent = null
  const isSpent = (event) => spent !== null && event.composedPath()[0] === spent
  for (const type of ['input', 'change']) addEventListener(type, (event) => { if (isSpent(event)) event.stopImmediatePropagation() }, true)

  addEventListener('click', (event) => {
    const path = event.composedPath().filter((node) => node instanceof Element)
    const element = path.find(activates)
    if (isSpent(event) && !(element && has(element, ATTRIBUTE))) return event.stopImmediatePropagation()
    if (!element || !has(element, ATTRIBUTE)) return
    const steps = resolve(parseActions(get(element, ATTRIBUTE)))
    if (!steps) return
    if (path.some((el) => isLink(el) || submitsOrResets(el))) event.preventDefault()
    event.stopImmediatePropagation()
    spent = element instanceof HTMLLabelElement ? element.control : element instanceof HTMLInputElement ? element : null
    if (spent) setTimeout(() => { spent = null }, 0)
    apply(steps)
  }, true)

  // --- The keyboard ---

  const NATIVE = new Set(['button', 'input', 'select', 'textarea', 'summary'])
  const needsHelp = (el) => has(el, ATTRIBUTE) && !(isHtml(el) && NATIVE.has(tag(el))) && !isLink(el) && parseActions(get(el, ATTRIBUTE)) !== null
  const operable = (el) => {
    if (needsHelp(el) && !(Number.parseInt(get(el, 'tabindex'), 10) >= 0)) call(el, 'setAttribute', 'tabindex', '0')
  }
  const scan = (root) => {
    if (root instanceof Element) operable(root)
    const query = root instanceof Element ? of(root, 'querySelectorAll') : ofDocument('querySelectorAll')
    for (const el of query.call(root, `[${ATTRIBUTE}]`)) operable(el)
  }
  addEventListener('keydown', (event) => {
    if ((event.key !== 'Enter' && event.key !== ' ') || event.ctrlKey || event.metaKey || event.altKey) return
    const element = event.composedPath()[0]
    if (!(element instanceof Element) || !needsHelp(element)) return
    event.preventDefault()
    if (!event.repeat) element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
  }, true)
  scan(document)
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') operable(record.target)
      else for (const node of record.addedNodes) if (node instanceof Element) scan(node)
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: [ATTRIBUTE, 'href'] })
}
