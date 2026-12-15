// The basic actions of WSNP (draft -01, Section 7.3), with the reader's own code: an element says in `data-wsnp-click`, `data-wsnp-change`,
// `data-wsnp-key` and `data-wsnp-hover` what a click, a change of a control, a key or the pointer's presence changes in what is shown. Plain script, run in
// each document of a snapshot (core/reader/script.ts puts it together): nothing of the file runs, only this.
//
// Elements and the document are reached through the prototypes of the platform: a page can name its own elements so that `form.children` or
// `document.body` give something else, and a list of actions must never be left half applied by that.

/** The only white space that separates the parts of a list (the five characters of HTML; U+00A0, U+FEFF and the like are not). */
const SEPARATOR = /[\t\n\f\r ]+/
const EDGES = /^[\t\n\f\r ]+|[\t\n\f\r ]+$/g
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
/** The keys a binding may name: those of UI Events that the draft lists, and a lowercase ASCII letter or a digit. */
const KEY = '(?:Enter|Escape|Space|ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown|[a-z0-9])'
const KEY_SET = new RegExp(`^${KEY}(?:,${KEY})*$`)

/** The parts of a list, which ";" separates (one ";" may end it). */
function parts(value) {
  const list = value.split(';')
  if (list.length > 1 && !list[list.length - 1].split(SEPARATOR).some(Boolean)) list.pop()
  return list
}

/** The action a text writes, or null when it is not one. */
function parseAction(text) {
  const [verb, ...args] = text.split(SEPARATOR).filter(Boolean)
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
  return action
}

/** The list a value writes (`data-wsnp-click` and `data-wsnp-change`), or null when it does not match the syntax. */
export function parseActions(value) {
  const list = []
  for (const part of parts(value)) {
    const action = parseAction(part)
    if (!action) return null
    list.push(action)
  }
  return list
}

/** The list of `data-wsnp-hover`: one that holds a `swap`, which cannot be put back, is not valid. */
export function parseHover(value) {
  const list = parseActions(value)
  return list && !list.some((action) => action.verb === 'swap') ? list : null
}

/** The bindings a value of `data-wsnp-key` writes, each with its keys and its actions, or null when it does not match the syntax. */
export function parseKeys(value) {
  const bindings = []
  for (const part of parts(value)) {
    const text = part.replace(EDGES, '')
    const colon = text.indexOf(':')
    if (colon >= 0 && KEY_SET.test(text.slice(0, colon).replace(EDGES, ''))) {
      const action = parseAction(text.slice(colon + 1))
      if (!action) return null
      bindings.push({ keys: text.slice(0, colon).replace(EDGES, '').split(','), actions: [action] })
    } else {
      // An action that follows a binding belongs to it; the first item cannot be one.
      const action = parseAction(text)
      if (!action || !bindings.length) return null
      bindings[bindings.length - 1].actions.push(action)
    }
  }
  return bindings
}

export function installActions() {
  const ATTRIBUTE = 'data-wsnp-click'
  const TRIGGERS = [ATTRIBUTE, 'data-wsnp-change', 'data-wsnp-key', 'data-wsnp-hover']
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

  /** What a name that holds "{value}" gives when the value of a control cannot make it a name, or names no element: its action is skipped. */
  const SKIPPED = Symbol('skipped')

  /**
   * The elements each action is about, or null when any of them cannot be applied: a list is never half applied. `value` is the value of the control
   * for a list of `data-wsnp-change`, where "{value}" in a name (written after the list has been read, in names only) stands for it; in every other
   * attribute it is `undefined` and "{value}" is just text.
   */
  const resolve = (list, value) => {
    if (!list) return null
    const written = (name) => (value !== undefined && name.includes('{value}') ? name.split('{value}').join(value) : name)
    const holdsValue = (name) => value !== undefined && name.includes('{value}')
    const steps = []
    for (const action of list) {
      const elements = action.targets.map((name) => {
        if (!holdsValue(name)) return byId(name)
        const result = written(name)
        return (NAME.test(result) && byId(result)) || SKIPPED
      })
      // A name with no "{value}" that names no element makes the list be ignored; one that has it, only skips the action.
      if (elements.some((el) => !el)) return null
      const name = action.name === null ? null : written(action.name)
      if (elements.includes(SKIPPED) || (name !== null && holdsValue(action.name) && !NAME.test(name))) continue
      if (action.verb === 'swap') {
        const [region, template] = elements
        const body = ofDocument('body')
        if (!body || region === body || !contains(body, region) || ['script', 'style', 'template'].includes(tag(region))) return null
        if (!(template instanceof HTMLTemplateElement) || contains(region, template)) return null
      }
      steps.push({ ...action, name, elements })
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

  /** The controls that say whether they show an element (the ones with a trigger, `aria-expanded` and `aria-controls`) say it anew. */
  const announce = (touched) => {
    if (!touched.size) return
    const controls = Array.from(ofDocument('querySelectorAll').call(document, TRIGGERS.map((trigger) => `[${trigger}][aria-expanded][aria-controls]`).join(', ')))
    for (const el of touched) {
      const id = get(el, 'id')
      if (!id) continue
      for (const control of controls) if (get(control, 'aria-controls') === id) call(control, 'setAttribute', 'aria-expanded', String(!has(el, 'hidden')))
    }
  }

  /** Applies the steps of a list. With `record`, every fact that changes (a `hidden` attribute, a class) is noted in it, to be put back. */
  const apply = (steps, record) => {
    const touched = new Set()
    const note = (el, kind, name, before, after) => record?.push({ el, kind, name, before, after })
    const hide = (el, hidden) => {
      if (has(el, 'hidden') === hidden) return
      if (hidden) call(el, 'setAttribute', 'hidden', '')
      else call(el, 'removeAttribute', 'hidden')
      touched.add(el)
      note(el, 'hidden', null, !hidden, hidden)
    }
    const mark = (el, name, on) => {
      const classes = of(el, 'classList')
      if (classes.contains(name) === on) return
      classes.toggle(name, on)
      note(el, 'class', name, !on, on)
    }
    for (const { verb, name, elements } of steps) {
      const [target] = elements
      if (verb === 'show') hide(target, false)
      else if (verb === 'hide') hide(target, true)
      else if (verb === 'toggle') hide(target, !has(target, 'hidden'))
      else if (verb === 'toggle-class') mark(target, name, !of(target, 'classList').contains(name))
      else if (verb === 'add-class') mark(target, name, true)
      else if (verb === 'remove-class') mark(target, name, false)
      else if (verb === 'swap') swap(target, elements[1])
      else {
        const items = Array.from(of(target, 'children')).filter((el) => !['script', 'style', 'template'].includes(tag(el)))
        const at = items.findIndex((el) => !has(el, 'hidden'))
        const to = at < 0 ? (verb === 'next' ? 0 : items.length - 1) : at + (verb === 'next' ? 1 : -1)
        if (items[to]) items.forEach((item, i) => hide(item, i !== to))
      }
    }
    announce(touched)
    scanHover(document)
  }

  /** Puts back the facts a hover noted, last first, each only when the element still has the value the actions gave it: what something else changed stays. */
  const putBack = (record) => {
    const touched = new Set()
    for (const { el, kind, name, before, after } of [...record].reverse()) {
      if (kind === 'hidden') {
        if (has(el, 'hidden') !== after) continue
        if (before) call(el, 'setAttribute', 'hidden', '')
        else call(el, 'removeAttribute', 'hidden')
        touched.add(el)
      } else if (of(el, 'classList').contains(name) === after) of(el, 'classList').toggle(name, before)
    }
    announce(touched)
  }

  // --- Change ---

  const valueOf = (control) => {
    const prototype = control instanceof HTMLInputElement ? HTMLInputElement.prototype : control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLTextAreaElement.prototype
    return Reflect.get(prototype, 'value', control)
  }

  // Before the clicks, whose handler spends the `change` of a control that applied click actions: the two triggers are independent.
  addEventListener('change', (event) => {
    // What the user did: not what a script (or the reader, putting back a field) made.
    if (!event.isTrusted) return
    const path = event.composedPath().filter((node) => node instanceof Element)
    const control = path[0]
    if (!control || !isHtml(control) || !['input', 'select', 'textarea'].includes(tag(control))) return
    const element = path.find((el) => has(el, 'data-wsnp-change'))
    if (!element) return
    const steps = resolve(parseActions(get(element, 'data-wsnp-change')), valueOf(control))
    if (steps) apply(steps)
  }, true)

  // --- Key ---

  const isField = (el) => isHtml(el) && (['input', 'textarea', 'select'].includes(tag(el)) || (el instanceof HTMLElement && Reflect.get(HTMLElement.prototype, 'isContentEditable', el)))
  /** The elements that keep Enter and Space for what they do: the ones a click activates from the keyboard. */
  const keepsEnter = (el) => isLink(el) || (isHtml(el) && (tag(el) === 'button' || tag(el) === 'summary')) || needsHelp(el)

  addEventListener('keydown', (event) => {
    if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.getModifierState('AltGraph')) return
    const path = event.composedPath().filter((node) => node instanceof Element)
    const target = path[0]
    if (!target) return
    const key = event.key === ' ' ? 'Space' : /^[A-Za-z]$/.test(event.key) ? event.key.toLowerCase() : event.key
    if (isField(target) && key !== 'Escape') return
    if ((key === 'Enter' || key === 'Space') && keepsEnter(target)) return
    for (const el of path) {
      if (!has(el, 'data-wsnp-key')) continue
      // An element whose value does not match, or with no binding for the key, is passed over.
      const binding = parseKeys(get(el, 'data-wsnp-key'))?.find((candidate) => candidate.keys.includes(key))
      if (!binding) continue
      // One that cannot be applied stops the search: the key does what it would do.
      const steps = resolve(binding.actions)
      if (!steps) return
      event.preventDefault()
      event.stopImmediatePropagation()
      // A repeat finds the binding and cancels the key, but applies nothing again.
      if (!event.repeat) apply(steps)
      return
    }
  }, true)

  // --- Hover ---

  const HOVER = 'data-wsnp-hover'
  /** Why each element with a hover is hovered (the pointer, a tap, the keyboard focus), and what it changed when it became so. */
  const hovers = new WeakMap()
  const hoverOf = (el) => {
    if (!hovers.has(el)) hovers.set(el, { pointer: false, tap: false, focus: false, hovered: false, record: null })
    return hovers.get(el)
  }
  const refreshHover = (el) => {
    const hover = hoverOf(el)
    const hovered = hover.pointer || hover.tap || hover.focus
    if (hovered === hover.hovered) return
    hover.hovered = hovered
    if (hovered) {
      // Read now, and never again while it stays so.
      const steps = has(el, HOVER) ? resolve(parseHover(get(el, HOVER))) : null
      if (!steps) return
      hover.record = []
      apply(steps, hover.record)
    } else if (hover.record) {
      putBack(hover.record)
      hover.record = null
    }
  }
  const hoversOf = (event) => event.composedPath().filter((node) => node instanceof Element && has(node, HOVER))

  // The pointer of a mouse or a pen; the events of a touch come at every touch and while the user scrolls. "pointerenter" and "pointerleave" do not bubble and the
  // browser does not run capture listeners above their target for them, so the reader takes "pointerover" and "pointerout", with the element the pointer
  // comes from or goes to: an element is entered when the pointer comes from outside it, and left when it goes outside.
  for (const type of ['pointerover', 'pointerout']) {
    addEventListener(type, (event) => {
      if (event.pointerType === 'touch') return
      const other = event.relatedTarget
      for (const el of hoversOf(event)) {
        if (other instanceof Node && contains(el, other)) continue
        hoverOf(el).pointer = type === 'pointerover'
        refreshHover(el)
      }
    }, true)
  }
  // The keyboard focus, as the browser shows it: the one a click gave to a button or a link does not count.
  addEventListener('focusin', (event) => {
    const target = event.composedPath()[0]
    if (!(target instanceof Element)) return
    let visible = false
    try {
      visible = call(target, 'matches', ':focus-visible')
    } catch {
      // (A browser without the selector has no focus of the keyboard to tell.)
    }
    for (const el of hoversOf(event)) {
      hoverOf(el).focus = visible
      refreshHover(el)
    }
  }, true)
  addEventListener('focusout', (event) => {
    const to = event.relatedTarget
    for (const el of hoversOf(event)) {
      if (to instanceof Node && contains(el, to)) continue
      hoverOf(el).focus = false
      refreshHover(el)
    }
  }, true)
  // A tap: a click by a touch pointer, until one lands outside. Before the clicks, whose handler stops the ones that apply actions.
  const tapped = new Set()
  addEventListener('click', (event) => {
    if (event.pointerType !== 'touch') return
    const inside = new Set(hoversOf(event))
    for (const el of inside) {
      hoverOf(el).tap = true
      tapped.add(el)
      refreshHover(el)
    }
    for (const el of [...tapped]) {
      if (inside.has(el)) continue
      hoverOf(el).tap = false
      tapped.delete(el)
      refreshHover(el)
    }
  }, true)

  /** An element with a hover that cannot take the focus, and holds none that can (now), is given `tabindex` 0; an explicit one is left as it is. */
  const tabIndexOf = (el) => {
    try {
      return Reflect.get(el instanceof SVGElement ? SVGElement.prototype : HTMLElement.prototype, 'tabIndex', el)
    } catch {
      return -1
    }
  }
  const canFocus = (el) => tabIndexOf(el) >= 0 && !call(el, 'matches', ':disabled') && (of(el, 'checkVisibility')?.call(el) ?? true)
  const reachable = (el) => {
    if (!has(el, HOVER) || has(el, 'tabindex') || tabIndexOf(el) >= 0 || !parseHover(get(el, HOVER))) return
    if (!Array.from(call(el, 'querySelectorAll', '*')).some(canFocus)) call(el, 'setAttribute', 'tabindex', '0')
  }
  const scanHover = (root) => {
    const query = root instanceof Element ? of(root, 'querySelectorAll') : ofDocument('querySelectorAll')
    if (root instanceof Element) reachable(root)
    for (const el of query.call(root, `[${HOVER}]`)) reachable(el)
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
    scanHover(root)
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
      if (record.type === 'attributes') {
        operable(record.target)
        reachable(record.target)
      } else for (const node of record.addedNodes) if (node instanceof Element) scan(node)
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: [ATTRIBUTE, HOVER, 'href'] })
}
