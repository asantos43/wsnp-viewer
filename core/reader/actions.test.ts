// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { installActions, parseActions } from './actions.js'
import { readerScript } from './script.ts'

// The basic actions of draft -01, Section 7.3: the syntax, then what a click does with a list.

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

describe('installActions', () => {
  beforeAll(() => installActions())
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

describe('readerScript', () => {
  it('puts the sources together as one script that parses', () => {
    const script = readerScript({ host: 's1', files: ['_wsnp/offline.js'] })
    expect(() => new Function(script)).not.toThrow()
    expect(script).not.toMatch(/^(import|export) /m)
  })
})
