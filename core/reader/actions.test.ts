// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { installActions, parseActions, parseHover, parseKeys } from './actions.js'
import { compileAbnf } from './abnf-regex.ts'
import { readerScript } from './script.ts'

// The basic actions of draft -01, Section 7.3: the syntax, then what a click, a change, a key and a hover do with a list.

beforeAll(() => installActions())

// The syntax as the draft writes it (Section 7.3, "Syntax" and "Key"), to set the parsers against.
const ABNF = String.raw`
actions      = *ws action *ws *( ";" *ws action *ws ) [ ";" *ws ]
action       = show / hide / toggle / toggle-class / add-class /
               remove-class / next / previous / swap
show         = %s"show" 1*ws target
hide         = %s"hide" 1*ws target
toggle       = %s"toggle" 1*ws target
toggle-class = %s"toggle-class" 1*ws name 1*ws target
add-class    = %s"add-class" 1*ws name 1*ws target
remove-class = %s"remove-class" 1*ws name 1*ws target
next         = %s"next" 1*ws target
previous     = %s"previous" 1*ws target
swap         = %s"swap" 1*ws target 1*ws target
target       = "#" name
name         = 1*name-char
name-char    = %x21-3A / %x3C-7E / %xA1-167F / %x1681-1FFF /
               %x200B-2027 / %x202A-202E / %x2030-205E /
               %x2060-2FFF / %x3001-D7FF / %xE000-10FFFF
               ; any Unicode scalar value but ";", the controls
               ; and the white space characters
ws           = %x09 / %x0A / %x0C / %x0D / %x20
               ; the ASCII whitespace of HTML
key-bindings = *ws binding *ws *( ";" *ws ( binding / action ) *ws )
               [ ";" *ws ]
binding      = key-set *ws ":" *ws action
key-set      = key *( "," key )
key          = %s"Enter" / %s"Escape" / %s"Space" /
               %s"ArrowLeft" / %s"ArrowRight" /
               %s"ArrowUp" / %s"ArrowDown" /
               %s"Home" / %s"End" / %s"PageUp" / %s"PageDown" /
               %x61-7A / %x30-39
               ; a lowercase ASCII letter or a digit
`
const grammar = compileAbnf(ABNF)
const ACTIONS_SYNTAX = grammar('actions')
const KEY_BINDINGS_SYNTAX = grammar('key-bindings')

/** A small deterministic generator, so that a failure can be replayed. */
function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

describe('parseActions', () => {
  it.each([
    'show #a',
    'show #a;',
    ' hide #a ; toggle #b ',
    'toggle-class open #a; add-class x #a; remove-class y #a',
    'next #a; previous #b',
    'swap #region #template',
    'show\t#a\n;\fhide\r#b',
    'show #café',
  ])('takes %j', (value) => expect(parseActions(value)).not.toBeNull())

  it.each([
    '',
    ';',
    'show #a;;',
    'show a',
    'show #',
    'Show #a',
    'show #a #b',
    'swap #region',
    'toggle-class #a',
    'delete #a',
    'show #a; delete #b',
    // (A no-break space or a byte order mark does not separate the parts.)
    'show\u00a0#a',
    'show\ufeff#a',
    'add-class a b #c',
  ])('refuses %j', (value) => expect(parseActions(value)).toBeNull())

  it('keeps the targets and the name of each action', () => {
    expect(parseActions('add-class on #a; swap #r #t')).toEqual([
      { verb: 'add-class', name: 'on', targets: ['a'] },
      { verb: 'swap', name: null, targets: ['r', 't'] },
    ])
  })
})

describe('parseHover', () => {
  it('takes the lists of actions that can be put back', () => {
    expect(parseHover('show #a; add-class open #b; toggle #c; next #d')).toHaveLength(4)
  })
  it.each(['swap #r #t', 'show #a; swap #r #t', '', 'show #a;;'])('refuses %j', (value) => expect(parseHover(value)).toBeNull())
})

describe('parseKeys', () => {
  it('reads each binding with its keys and its actions', () => {
    expect(parseKeys('ArrowLeft: previous #pics; ArrowRight,d: next #pics; hide #x; Escape: hide #help;')).toEqual([
      { keys: ['ArrowLeft'], actions: [{ verb: 'previous', name: null, targets: ['pics'] }] },
      { keys: ['ArrowRight', 'd'], actions: [{ verb: 'next', name: null, targets: ['pics'] }, { verb: 'hide', name: null, targets: ['x'] }] },
      { keys: ['Escape'], actions: [{ verb: 'hide', name: null, targets: ['help'] }] },
    ])
  })

  it('takes the white space the draft allows, and a name with a colon in it', () => {
    expect(parseKeys(' a : show #a ; b:hide #b ')).toHaveLength(2)
    expect(parseKeys('Enter,Space\t:\nshow #a:b')).toEqual([{ keys: ['Enter', 'Space'], actions: [{ verb: 'show', name: null, targets: ['a:b'] }] }])
  })

  it.each([
    // The first item is a binding.
    'show #a; a: hide #b',
    '',
    ';',
    // A key that is not in the set: Tab never, uppercase letters, names with another case, modifiers, function keys, two characters.
    'Tab: show #a',
    'A: show #a',
    'enter: show #a',
    'Shift+a: show #a',
    'F1: show #a',
    'ab: show #a',
    'é: show #a',
    // A key set has no white space inside.
    'Enter, Space: show #a',
    'Enter ,Space: show #a',
    'Enter Space: show #a',
    'Enter,: show #a',
    // What follows a key set is one action.
    'Enter:',
    'Enter: show #a, hide #b',
    'Enter: Escape: hide #a',
    'Enter show #a',
    'Enter: nope #a',
    'a: show #a;;',
    // One bad item makes the whole value be ignored.
    'a: show #a; B: show #b',
    'a: show #a; frobnicate #b',
  ])('ignores %j whole', (value) => expect(parseKeys(value)).toBeNull())

  it('has no "{value}" outside a change list: it is part of a name', () => {
    expect(parseKeys('a: show #p{value}')).toEqual([{ keys: ['a'], actions: [{ verb: 'show', name: null, targets: ['p{value}'] }] }])
  })
})

describe('the parsers and the syntax of the draft', () => {
  const whitespace = [' ', '  ', '\t', '\n', '\f', '\r']
  const NAMES = ['a', 'é', '日', 'a:b', 'x-1', '😀', '{value}', 'a\u00a0b', '\ufeff', 'a\u2028b', 'a;b']
  const KEYS = ['Enter', 'Escape', 'Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'a', 'z', '0', '9']
  const BAD_KEYS = ['Tab', 'enter', 'A', 'Z', 'ab', '', ' ', 'Shift', 'F1', '?', '+', 'Shift+a', 'Backspace', ';', ':', 'é', 'PageUP', '10']
  const VERBS = ['show', 'hide', 'toggle', 'toggle-class', 'add-class', 'remove-class', 'next', 'previous', 'swap']

  it('agrees with the ABNF on every code point, as a character of a name and as a separator', () => {
    const accepted = (name: string): boolean => ACTIONS_SYNTAX.test(`show #${name}`)
    const parsed = (name: string): boolean => parseActions(`show #${name}`) !== null
    for (let code = 0; code <= 0x10ffff; code++) {
      // (A lone surrogate is a character of a JavaScript string that is not a Unicode scalar value.)
      const ch = String.fromCodePoint(code)
      const written = accepted(`x${ch}`)
      if (parsed(`x${ch}`) !== written) throw new Error(`U+${code.toString(16)} in a name: the parser and the ABNF disagree`)
      if ((parseActions(`show${ch}#a`) !== null) !== ACTIONS_SYNTAX.test(`show${ch}#a`)) throw new Error(`U+${code.toString(16)} as a separator: the parser and the ABNF disagree`)
    }
  })

  it('agrees with the ABNF on random lists of actions', () => {
    const next = random(7)
    const pick = <T,>(list: T[]): T => list[Math.floor(next() * list.length)]
    const action = (): string => {
      const verb = pick(VERBS)
      const name = pick(NAMES)
      let args = { 'toggle-class': ['c', '#a'], 'add-class': [name, '#a'], 'remove-class': ['c', `#${name}`], swap: ['#r', '#t'] }[verb] ?? [`#${name}`]
      if (next() < 0.1) args = next() < 0.5 ? args.slice(0, -1) : [...args, '#z']
      return [verb, ...args].join(pick(whitespace))
    }
    let accepted = 0
    for (let i = 0; i < 20000; i++) {
      const value = pick(['', ' ', '\n']) + Array.from({ length: 1 + Math.floor(next() * 3) }, action).join(pick([';', ' ; ', ';\n'])) + pick(['', ';', '; ', ';;'])
      const want = ACTIONS_SYNTAX.test(value)
      accepted += Number(want)
      expect(parseActions(value) !== null, JSON.stringify(value)).toBe(want)
      expect(parseHover(value) !== null, JSON.stringify(value)).toBe(want && !parseActions(value)?.some((a) => a.verb === 'swap'))
    }
    // (The test would say nothing if the generator never wrote a value the syntax takes.)
    expect(accepted).toBeGreaterThan(2000)
  })

  it('agrees with the ABNF on random values of data-wsnp-key', () => {
    const next = random(11)
    const pick = <T,>(list: T[]): T => list[Math.floor(next() * list.length)]
    const action = (): string => {
      const verb = pick(VERBS)
      const name = pick(NAMES)
      const args = { 'toggle-class': ['c', '#a'], 'add-class': [name, '#a'], 'remove-class': ['c', `#${name}`], swap: ['#r', '#t'] }[verb] ?? [`#${name}`]
      return [verb, ...(next() < 0.1 ? args.slice(0, -1) : args)].join(pick([' ', '  ', '\n']))
    }
    const binding = (bad: boolean): string => {
      const keys = Array.from({ length: pick([1, 1, 2, 3]) }, () => pick(bad && next() < 0.5 ? BAD_KEYS : KEYS))
      const separator = bad && next() < 0.2 ? pick([', ', ' ,', ' ', ',,']) : ','
      return keys.join(separator) + pick(['', ' ', ' ', '\t']) + pick([':', ':', ': ', ' : ', '\n:\n']) + action()
    }
    const values: string[] = []
    for (let i = 0; i < 20000; i++) {
      const parts = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, at) => (at === 0 || next() < 0.6 ? binding(next() < 0.3) : action()))
      if (next() < 0.1) parts[0] = action()
      values.push(pick(['', ' ', '\n']) + parts.join(';') + pick(['', ';', '; ', ' ;', ';;']))
    }
    // Values made of the pieces of the syntax, in any order.
    const atoms = ['Enter', 'Escape', 'Space', 'a', '1', ':', ',', ';', ' ', 'show', '#a', 'hide', 'Tab', 'A', '\n', 'next', '#g', 'é', 'ArrowLeft']
    for (let i = 0; i < 20000; i++) values.push(Array.from({ length: 1 + Math.floor(next() * 8) }, () => pick(atoms)).join(''))
    let accepted = 0
    for (const value of values) {
      const want = KEY_BINDINGS_SYNTAX.test(value)
      accepted += Number(want)
      expect(parseKeys(value) !== null, JSON.stringify(value)).toBe(want)
    }
    expect(accepted).toBeGreaterThan(2000)
  })

  it('takes exactly the 36 characters of a-z and 0-9 as one-character keys', () => {
    const keys: string[] = []
    for (let code = 0; code <= 0xffff; code++) {
      const ch = String.fromCharCode(code)
      if (parseKeys(`${ch}: show #a`) !== null) keys.push(ch)
    }
    expect(keys.join('')).toBe('0123456789abcdefghijklmnopqrstuvwxyz')
  })
})

describe('installActions', () => {
  beforeEach(() => void (document.body.innerHTML = ''))
  const click = (id: string) => document.getElementById(id)!.click()
  const el = (id: string) => document.getElementById(id)!

  it('applies a list, and says it in the controls that tell what they show', () => {
    document.body.innerHTML = '<button id="go" data-wsnp-click="toggle #a; add-class on #b" aria-controls="a" aria-expanded="false">go</button><div id="a" hidden></div><div id="b"></div>'
    click('go')
    expect(el('a').hidden).toBe(false)
    expect(el('b').className).toBe('on')
    expect(el('go').getAttribute('aria-expanded')).toBe('true')
  })

  it('does nothing at all when one of its actions cannot be applied', () => {
    document.body.innerHTML = '<button id="go" data-wsnp-click="show #a; show #missing">go</button><div id="a" hidden></div>'
    click('go')
    expect(el('a').hidden).toBe(true)
  })

  it('steps through the children of an element, and stops at the ends', () => {
    document.body.innerHTML = '<button id="n" data-wsnp-click="next #s">n</button><div id="s"><p id="one">1</p><p id="two" hidden>2</p></div>'
    click('n')
    expect([el('one').hidden, el('two').hidden]).toEqual([true, false])
    click('n')
    expect([el('one').hidden, el('two').hidden]).toEqual([true, false])
  })

  it('swaps in a copy of a fragment that can run nothing', () => {
    document.body.innerHTML = `<button id="go" data-wsnp-click="swap #r #t">go</button><div id="r">old</div>
<template id="t"><p onclick="x()" ONLOAD="y()">new</p><script>z()</script><base href="/x/"><meta http-equiv="refresh" content="0"><object></object><embed></template>`
    click('go')
    expect(el('r').innerHTML).toBe('<p>new</p>')
  })

  it('leaves a click that applies a list to nothing else', () => {
    document.body.innerHTML = '<div id="outer"><a id="go" href="#x" data-wsnp-click="show #a">go</a></div><div id="a" hidden></div>'
    let heard = 0
    el('outer').addEventListener('click', () => (heard += 1))
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    el('go').dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(heard).toBe(0)
  })
})

describe('the triggers', () => {
  beforeEach(() => void (document.body.innerHTML = ''))
  const el = (id: string) => document.getElementById(id)!
  const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true, ...init })
    target.dispatchEvent(event)
    return event
  }
  /** The pointer comes into an element from outside the page's elements (`related` null), or goes out of it; or moves from an element to another. */
  const pointer = (type: 'pointerenter' | 'pointerleave', id: string, pointerType = 'mouse', related: string | null = null) => {
    const event = new Event(type === 'pointerenter' ? 'pointerover' : 'pointerout', { bubbles: true, cancelable: true, composed: true }) as Event & { pointerType: string; relatedTarget: EventTarget | null }
    event.pointerType = pointerType
    event.relatedTarget = related ? el(related) : null
    el(id).dispatchEvent(event)
  }

  describe('data-wsnp-key', () => {
    it('applies the binding of the key, and cancels what the key would do', () => {
      document.body.innerHTML = '<div id="g"><i id="one">1</i><i id="two" hidden>2</i></div><p id="help" hidden></p>'
      document.body.setAttribute('data-wsnp-key', 'ArrowRight: next #g; h: show #help; Escape: hide #help')
      const event = press('ArrowRight')
      expect([el('one').hidden, el('two').hidden, event.defaultPrevented]).toEqual([true, false, true])
      press('h')
      expect(el('help').hidden).toBe(false)
      press('Escape')
      expect(el('help').hidden).toBe(true)
      document.body.removeAttribute('data-wsnp-key')
    })

    it('lowercases a letter, takes Space for " ", and applies nothing with a modifier or in a composition', () => {
      document.body.innerHTML = '<div data-wsnp-key="a: show #x; Space: show #y"><div id="b" tabindex="0">b</div></div><i id="x" hidden></i><i id="y" hidden></i>'
      for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey']) press('a', { [modifier]: true }, el('b'))
      press('a', { isComposing: true }, el('b'))
      expect([el('x').hidden, el('y').hidden]).toEqual([true, true])
      press('A', {}, el('b'))
      press(' ', {}, el('b'))
      expect([el('x').hidden, el('y').hidden]).toEqual([false, false])
    })

    it('leaves the keys of a field to it, except Escape', () => {
      document.body.innerHTML = '<div data-wsnp-key="a: show #x; Escape: show #y"><input id="i"><textarea id="t"></textarea><select id="s"><option>1</option></select></div><i id="x" hidden></i><i id="y" hidden></i>'
      for (const id of ['i', 't', 's']) {
        expect(press('a', {}, el(id)).defaultPrevented).toBe(false)
        expect(el('x').hidden).toBe(true)
      }
      press('Escape', {}, el('i'))
      expect(el('y').hidden).toBe(false)
    })

    it('leaves Enter and Space to the links, buttons and elements a click activates', () => {
      document.body.innerHTML = `<div data-wsnp-key="Enter: show #x; Space: show #y; a: show #z">
<button id="b" type="button">b</button><a id="l" href="#e">l</a><summary id="su">s</summary><div id="op" role="button" data-wsnp-click="show #z">op</div><div id="plain" tabindex="0">p</div></div>
<i id="x" hidden></i><i id="y" hidden></i><i id="z" hidden></i>`
      for (const id of ['b', 'l', 'su', 'op']) {
        press('Enter', {}, el(id))
        press(' ', {}, el(id))
      }
      expect([el('x').hidden, el('y').hidden]).toEqual([true, true])
      press('a', {}, el('b'))
      expect(el('z').hidden).toBe(false)
      press('Enter', {}, el('plain'))
      expect(el('x').hidden).toBe(false)
    })

    it('uses the closest binding for the key, passing over an element that has none or a value that does not match', () => {
      document.body.innerHTML = `<div id="outer" data-wsnp-key="Escape: hide #o; Enter: show #m"><div data-wsnp-key="Escape hide #o"><div id="in" tabindex="0" data-wsnp-key="Enter: show #n"></div></div></div>
<i id="o">o</i><i id="m" hidden></i><i id="n" hidden></i>`
      press('Enter', {}, el('in'))
      expect([el('m').hidden, el('n').hidden]).toEqual([true, false])
      press('Escape', {}, el('in'))
      expect(el('o').hidden).toBe(true)
    })

    it('stops at a binding that cannot be applied: the key does what it would do', () => {
      document.body.innerHTML = '<div data-wsnp-key="Escape: hide #o"><div id="in" tabindex="0" data-wsnp-key="Escape: show #nope"></div></div><i id="o">o</i>'
      const event = press('Escape', {}, el('in'))
      expect([el('o').hidden, event.defaultPrevented]).toEqual([false, false])
    })

    it('takes the first binding of a key, and applies all or none of its actions', () => {
      document.body.innerHTML = '<div id="d" tabindex="0" data-wsnp-key="a: show #a; a: show #b; b: show #a; hide #nope"></div><i id="a" hidden></i><i id="b" hidden></i>'
      press('a', {}, el('d'))
      expect([el('a').hidden, el('b').hidden]).toEqual([false, true])
      el('a').hidden = true
      press('b', {}, el('d'))
      expect(el('a').hidden).toBe(true)
    })

    it('cancels a repeat, and applies nothing for it', () => {
      document.body.innerHTML = '<div id="g"><i>1</i><i hidden>2</i><i hidden>3</i></div>'
      document.body.setAttribute('data-wsnp-key', 'ArrowDown: next #g')
      const first = press('ArrowDown')
      const repeat = press('ArrowDown', { repeat: true })
      expect([first.defaultPrevented, repeat.defaultPrevented]).toEqual([true, true])
      expect(Array.from(el('g').children, (child) => (child as HTMLElement).hidden)).toEqual([true, false, true])
      document.body.removeAttribute('data-wsnp-key')
    })

    it('stops the other handlers of the reader when it applies, and not when it does not', () => {
      document.body.innerHTML = '<div data-wsnp-key="a: show #x"><button id="b" type="button">b</button></div><i id="x" hidden></i>'
      const heard: string[] = []
      const listener = (event: Event) => heard.push((event as KeyboardEvent).key)
      window.addEventListener('keydown', listener, true)
      document.addEventListener('keydown', listener, true)
      press('a', {}, el('b'))
      press('q', {}, el('b'))
      window.removeEventListener('keydown', listener, true)
      document.removeEventListener('keydown', listener, true)
      // (The listener of the window comes after the reader's, so only the key nobody bound reaches it, there and on the document.)
      expect(heard).toEqual(['q', 'q'])
    })

    it('does nothing in a value that does not match the syntax', () => {
      document.body.innerHTML = '<div id="d" tabindex="0" data-wsnp-key="a: show #x; B: show #x"></div><i id="x" hidden></i>'
      expect(press('a', {}, el('d')).defaultPrevented).toBe(false)
      expect(el('x').hidden).toBe(true)
    })
  })

  describe('data-wsnp-change', () => {
    // (A change a script makes is not the user's: only the events of the browser itself count, which these tests cannot make; the end-to-end tests do.)
    it('applies nothing for a change that is not the user', () => {
      document.body.innerHTML = '<input id="c" type="checkbox" data-wsnp-change="show #x"><i id="x" hidden></i>'
      el('c').dispatchEvent(new Event('change', { bubbles: true }))
      expect(el('x').hidden).toBe(true)
    })
  })

  describe('data-wsnp-hover', () => {
    it('applies the list when the pointer comes, and puts back what it changed when it goes', () => {
      document.body.innerHTML = `<div id="h" data-wsnp-hover="show #a; add-class on #c; toggle #t; next #g" aria-expanded="false" aria-controls="a">h</div>
<i id="a" hidden></i><i id="c" class="x"></i><i id="t"></i><div id="g"><i id="g1">1</i><i id="g2" hidden>2</i></div><div id="out">o</div>`
      const state = () => [el('a').hidden, el('c').className, el('t').hidden, el('g1').hidden, el('g2').hidden, el('h').getAttribute('aria-expanded')]
      const before = state()
      pointer('pointerenter', 'h')
      expect(state()).toEqual([false, 'x on', true, true, false, 'true'])
      pointer('pointerenter', 'h')
      pointer('pointerleave', 'h')
      expect(state()).toEqual(before)
    })

    it('puts back only what still holds, and not what was already so', () => {
      document.body.innerHTML = '<div id="h" data-wsnp-hover="show #a; show #b; add-class on #c; add-class off #c">h</div><i id="a" hidden></i><i id="b"></i><i id="c" class="off"></i>'
      pointer('pointerenter', 'h')
      // Something else hides #a and takes a class away while it is hovered.
      el('a').hidden = true
      el('c').classList.remove('on')
      pointer('pointerleave', 'h')
      expect([el('a').hidden, el('b').hidden, el('c').className]).toEqual([true, false, 'off'])
    })

    it('is entered when the pointer comes from outside it, and left when it goes outside, not when it moves among the elements inside', () => {
      document.body.innerHTML = '<div id="h" data-wsnp-hover="show #a"><b id="in">in</b><i id="in2">in2</i></div><i id="a" hidden></i><p id="out">o</p>'
      pointer('pointerenter', 'in', 'mouse', 'out')
      expect(el('a').hidden).toBe(false)
      el('a').hidden = true
      pointer('pointerleave', 'in', 'mouse', 'in2')
      pointer('pointerenter', 'in2', 'mouse', 'in')
      pointer('pointerleave', 'in2', 'mouse', 'h')
      pointer('pointerenter', 'h', 'mouse', 'in2')
      expect(el('a').hidden).toBe(true)
      pointer('pointerleave', 'h', 'mouse', 'out')
      pointer('pointerenter', 'out', 'mouse', 'h')
      pointer('pointerenter', 'h', 'mouse', 'out')
      expect(el('a').hidden).toBe(false)
    })

    it('does not count a touch pointer, and refuses a list with a swap', () => {
      document.body.innerHTML = '<div id="h" data-wsnp-hover="show #a">h</div><div id="s" data-wsnp-hover="show #a; swap #r #t">s</div><i id="a" hidden></i><div id="r"></div><template id="t">x</template>'
      pointer('pointerenter', 'h', 'touch')
      expect(el('a').hidden).toBe(true)
      pointer('pointerenter', 's', 'pen')
      expect([el('a').hidden, el('r').innerHTML]).toEqual([true, ''])
      pointer('pointerenter', 'h', 'pen')
      expect(el('a').hidden).toBe(false)
      pointer('pointerleave', 'h', 'touch')
      expect(el('a').hidden).toBe(false)
    })

    it('does nothing when its list cannot be applied, and reads it again only when the element becomes hovered anew', () => {
      document.body.innerHTML = '<div id="h" data-wsnp-hover="show #a; show #nope">h</div><i id="a" hidden></i>'
      pointer('pointerenter', 'h')
      expect(el('a').hidden).toBe(true)
      pointer('pointerleave', 'h')
      el('h').setAttribute('data-wsnp-hover', 'show #a')
      pointer('pointerenter', 'h')
      expect(el('a').hidden).toBe(false)
      el('h').setAttribute('data-wsnp-hover', 'show #b')
      pointer('pointerleave', 'h')
      expect(el('a').hidden).toBe(true)
    })

    // (Which elements take the focus is the browser's to say: the end-to-end tests try that, with a link, a button and a hidden one inside.)
    it('gives an element that cannot take the focus tabindex 0, and leaves an explicit one and an invalid list alone', async () => {
      document.body.innerHTML = `<div id="plain" data-wsnp-hover="show #a">text</div><div id="minus" tabindex="-1" data-wsnp-hover="show #a">m</div>
<div id="bad" data-wsnp-hover="swap #r #t">b</div><i id="a" hidden></i>`
      // The observer of the reader sees the elements that come after it has started.
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(['plain', 'minus', 'bad'].map((id) => el(id).getAttribute('tabindex'))).toEqual(['0', '-1', null])
    })
  })
})

describe('readerScript', () => {
  it('puts the sources together as one script that parses', () => {
    const script = readerScript({ host: 's1', files: ['_wsnp/offline.js'] })
    expect(() => new Function(script)).not.toThrow()
    expect(script).not.toMatch(/^(import|export) /m)
  })
})
