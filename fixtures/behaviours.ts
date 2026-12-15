// Synthetic snapshots for the reader's rules on script: the examples of the behaviour documents of the specification (draft -01, behaviors/), pages shaped
// as PageKeep saves them, a page of basic actions, and the scripts a file may carry, none of which may run.
import zlib from 'node:zlib'
import { type FixtureFile, PNG_1X1 } from './build.ts'

/** What any script of the file would do if it ran. */
export const MARK = `document.documentElement.setAttribute('data-file-script', 'ran')`

/** A PNG of one colour. */
export function picture(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(zlib.crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const rows = Buffer.alloc((width * 3 + 1) * height, 120)
  for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

const json = (id: string, data: unknown): string => `<script type="application/json" id="${id}">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`
const page = (title: string, body: string, script = '<script src="_wsnp/offline.js"></script>'): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="assets/styles/page.css"></head><body>${body}${script}</body></html>`

const CSS = `body{margin:8px;font:16px sans-serif}
.collapse:not(.show),.dropdown-menu:not(.show){display:none}
[data-snap-sequence]{display:block;width:300px;height:200px}
[data-snap-slider]{white-space:nowrap}`

// ---------------------------------------------------------------- the behaviours: the examples of their documents, and PageKeep's shapes

const radios = '<label><input type="radio" name="ready" value="yes"> Yes</label> <label><input type="radio" name="ready" value="no"> No</label>'
const pagerPage = (text: string) => `<p>${text}</p><button type="button" aria-label="Previous">&lt;</button><button type="button" aria-label="Next">&gt;</button>`

export const BEHAVIOUR_PAGES: Record<string, string> = {
  tabs: `<div role="tablist">
  <button role="tab" aria-selected="true" aria-controls="one">One</button>
  <button role="tab" aria-selected="false" aria-controls="two">Two</button>
</div>
<div role="tabpanel" id="one">First panel</div>
<div role="tabpanel" id="two" hidden>Second panel</div>`,

  disclosure: `<button type="button" aria-expanded="false" aria-controls="more">Details</button>
<div id="more" hidden>More about it, with <span id="note">a note</span>.</div>
<a href="#note">See the note</a>
<div style="height:1000px"></div>
<a href="#extra" id="control-link" aria-expanded="false" aria-controls="extra">A link that opens</a>
<div id="extra" hidden>Extra.</div>
<button type="button">Expand all</button>`,

  toggles: `<button type="button" data-bs-toggle="collapse" data-bs-target="#more" aria-expanded="false" class="collapsed">Details</button>
<div id="more" class="collapse">More about it.</div>
<div class="dropdown"><button type="button" id="menu" data-bs-toggle="dropdown" aria-expanded="false">Menu</button><div class="dropdown-menu"><a href="#x">Entry</a></div></div>
<p id="outside">Outside.</p>`,

  modal: `<button type="button" aria-haspopup="dialog" aria-controls="about">About</button>
<dialog id="about">
  <p>What this is.</p>
  <button type="button" aria-label="Close">x</button>
</dialog>`,

  choices: `<div data-snap-choices="q1">
  <div>${radios}</div>
</div>
${json('snap-choices', { q1: { group: { name: 'ready' }, up: 1, parent: null, pages: [`<div>${radios}</div><p>Then go on.</p>`, `<div>${radios}</div><p>Come back later.</p>`] } })}`,

  // A question of elements with a role, and one revealed by its answer (the parent applies only while that answer is chosen).
  'choices-roles': `<div data-snap-choices="q1 q2"><div><div role="radiogroup"><div role="radio" aria-checked="false">Red</div><div role="radio" aria-checked="false">Blue</div></div></div></div>
${json('snap-choices', {
  q1: { group: { text: 'Red|Blue' }, up: 1, parent: null, pages: ['<div><div role="radiogroup"><div role="radio">Red</div><div role="radio">Blue</div></div></div><p><label><input type="checkbox" id="more"> Tell me more</label></p>', '<div><div role="radiogroup"><div role="radio">Red</div><div role="radio">Blue</div></div></div><p>Blue it is.</p>'] },
  q2: { group: { checkbox: { id: 'more', name: '', value: '', text: 'Tell me more' } }, up: 1, parent: { id: 'q1', option: 0 }, pages: ['<label><input type="checkbox" id="more"> Tell me more</label>', '<label><input type="checkbox" id="more"> Tell me more</label><em>More about red.</em>'] },
})}`,

  pager: `<div data-snap-pager="p1">${pagerPage('First item')}</div>
${json('snap-pagers', { p1: { start: 0, pages: [pagerPage('First item'), pagerPage('Second item')] } })}`,

  slider: `<button type="button" data-snap-slider-prev="s1">&lt;</button>
<button type="button" data-snap-slider-next="s1">&gt;</button>
<div data-snap-slider="s1">
  <div data-snap-part="s1:0" class="slide active">One</div>
  <div data-snap-part="s1:1" class="slide">Two</div>
</div>
${json('snap-sliders', { s1: { start: 0, attrs: ['class', 'title'], parts: [[['slide active', null], ['slide', null]], [['slide', 'not allowed'], ['slide active', 'not allowed']]], positions: null, arrows: [[null, null], [null, null]] } })}`,

  sequence: `<img data-snap-sequence src="assets/images/page-1.png" alt="Page">
<a href="#" data-snap-seq-page="1" data-snap-seq-step="-1">Previous</a>
<span data-snap-seq-current>1</span>
<a href="#" data-snap-seq-page="2" data-snap-seq-step="1">Next</a>
${json('snap-sequence', { pictures: ['assets/images/page-1.png', 'assets/images/page-2.png'], start: 0, bars: null, jump: null, states: null, pictureStep: 0, modes: null })}`,

  // Right to left, the side of the picture deciding, a link around it that goes elsewhere; a list, a jump window and view modes.
  'sequence-rtl': `<a id="around" href="disclosure.html"><img data-snap-sequence src="assets/images/page-1.png" alt="Page"></a>
<span data-snap-seq-current>1</span>
<select data-snap-seq-select aria-label="Pages"><option>Page 1</option><option>Page 2</option><option>Page 3</option></select>
<button type="button" data-snap-seq-jump>Go to</button>
<button type="button" data-snap-mode="0">Wide</button><div id="modes" data-snap-mode-target="0" class="narrow"></div>
${json('snap-sequence', { pictures: ['assets/images/page-1.png', 'assets/images/page-2.png', 'assets/images/page-3.png'], start: 0, bars: null, jump: null, states: null, pictureStep: 1, direction: 'rtl', pictureSides: true, modes: [[['wide', null]]] })}`,

  // `pictureSides` and `pictureStep` that are not what the contract allows are as if absent.
  'sequence-plain': `<img data-snap-sequence src="assets/images/page-1.png" alt="Page"><span data-snap-seq-current>1</span>
${json('snap-sequence', { pictures: ['assets/images/page-1.png', 'assets/images/page-2.png'], start: 0, bars: null, jump: null, states: null, pictureStep: '1', pictureSides: 'yes', modes: null })}`,

  lightbox: `<a href="assets/images/large-1.png" data-snap-lightbox="g1" data-caption="One">
  <img src="assets/images/small-1.png" alt="One" width="40" height="40"></a>
<a href="assets/images/large-2.png" data-snap-lightbox="g1" data-caption="Two">
  <img src="assets/images/small-2.png" alt="Two" width="40" height="40"></a>`,

  editors: `<div>
  <button type="button">Copy</button>
  <button type="button">Enable word wrap</button>
  <pre data-snap-editor style="white-space: pre">const answer = 42;</pre>
</div>`,

  splitter: `<div style="display: flex; width: 600px; height: 100px">
  <div id="left" style="flex: 1 1 0px">Left</div>
  <div role="separator" tabindex="0" style="width: 6px"></div>
  <div id="right" style="flex: 1 1 0px">Right</div>
</div>`,
}

/** The snapshot of the behaviours: a page each. `script` is what `_wsnp/offline.js` holds (PageKeep's own script, or one that leaves a mark). */
export function behaviourFiles(script: string): FixtureFile[] {
  const pages = Object.entries(BEHAVIOUR_PAGES).map(([name, body]) => ({ path: `${name}.html`, type: 'text/html', data: page(name, body) }))
  return [
    { path: 'index.html', type: 'text/html', data: page('Behaviours', '<h1>Behaviours</h1>'), source: 'generated' },
    ...pages,
    // The same markup in a page that loads no script of `_wsnp/`: no behaviour is given to it.
    { path: 'without.html', type: 'text/html', data: page('Without', BEHAVIOUR_PAGES.tabs, '') },
    { path: 'assets/styles/page.css', type: 'text/css', data: CSS },
    ...['page-1', 'page-2', 'page-3', 'large-1', 'large-2'].map((name) => ({ path: `assets/images/${name}.png`, type: 'image/png', data: picture(300, 200) })),
    ...['small-1', 'small-2'].map((name) => ({ path: `assets/images/${name}.png`, type: 'image/png', data: PNG_1X1 })),
    { path: '_wsnp/offline.js', type: 'text/javascript', data: script, source: 'generated' },
  ]
}

// ---------------------------------------------------------------- the basic actions, and every way a file may try to run a script

const HOSTILE_SCRIPTS = `<script>${MARK}</script>
<script src="assets/scripts/other.js"></script>
<script src="_wsnp/offline.js"></script>
<script type="module" src="_wsnp/module.js"></script>
<img src="assets/images/missing.png" alt="" onerror="${MARK}">
<img src="assets/images/logo.png" alt="" onload="${MARK}">
<svg width="10" height="10" onload="${MARK}"><script>${MARK}</script></svg>
<a id="js-link" href="javascript:void ${MARK}">A javascript: link</a>
<button type="button" id="handler" onclick="${MARK}">A handler</button>
<details ontoggle="${MARK}" open><summary>Summary</summary>Text</details>
<object data="assets/frame.svg" type="image/svg+xml" width="10" height="10"></object>
<iframe id="svg" src="assets/frame.svg" width="40" height="20"></iframe>`

const ACTIONS = `<button type="button" data-wsnp-click="toggle #more" aria-expanded="false" aria-controls="more">Details</button>
<div id="more" hidden>More about it.</div>

<button type="button" data-wsnp-click="previous #pics">Back</button>
<button type="button" data-wsnp-click="next #pics">Forward</button>
<div id="pics"><span>one</span><template><span>no</span></template><span hidden>two</span><span hidden>three</span></div>

<button type="button" data-wsnp-click="  show #a ;hide #b;add-class on #c; remove-class off #c; toggle-class flip #c ;">Several</button>
<p id="a" hidden>A</p><p id="b">B</p><p id="c" class="off">C</p>

<button type="button" id="half" data-wsnp-click="show #a2; hide #nothing">Half</button><p id="a2" hidden>A2</p>
<button type="button" id="unknown" data-wsnp-click="show #a2; remove #c">Unknown</button>
<button type="button" id="nbsp" data-wsnp-click="show&#160;#a2">No-break space</button>
<a id="bad-link" href="#end" data-wsnp-click="show #nothing">Follows</a>
<a id="good-link" href="#end" data-wsnp-click="show #a2">Does not follow</a>
<div data-wsnp-click="show #a3"><a id="inside-link" href="#end">A link inside keeps what it does</a></div><p id="a3" hidden>A3</p>

<div id="plain" role="button" data-wsnp-click="toggle #by-key">Operable</div><p id="by-key" hidden>By key</p>
<div id="not-operable" data-wsnp-click="nonsense">Not an action</div>

<label><input type="checkbox" id="box" data-wsnp-click="toggle #extra"> Tell me more</label><p id="extra" hidden>Extra</p>

<button type="button" data-wsnp-click="swap #region #fragment">Put in</button>
<div id="region"><button type="button" id="again" data-wsnp-click="swap #region #fragment">Again</button></div>
<template id="fragment"><button type="button" id="again" data-wsnp-click="swap #region #fragment" onclick="${MARK}">Again</button>
<p id="swapped">Swapped in</p><img src="assets/images/logo.png" alt="" onload="${MARK}"><script>${MARK}</script><svg><script>${MARK}</script></svg>
<base href="https://example.com/"><meta http-equiv="refresh" content="0;url=https://example.com/"><object data="assets/frame.svg"></object><embed src="assets/frame.svg">
<span id="new-plain" data-wsnp-click="toggle #by-key">Also operable</span>
<template><p onclick="${MARK}">Nested</p><script>${MARK}</script></template></template>

<button type="button" data-wsnp-click="swap #pics #fragment-outside">Missing template</button>
<button type="button" data-wsnp-click="show #héllo; show #日本">Names</button><p id="héllo" hidden>é</p><p id="日本" hidden>日本</p>
<form id="form"><input name="getAttribute"><input name="children"><button id="submit" data-wsnp-click="show #in-form">Send</button></form><p id="in-form" hidden>In form</p>
<iframe id="inline" width="300" height="80" srcdoc="&lt;button type=&quot;button&quot; data-wsnp-click=&quot;toggle #x&quot;&gt;In a frame&lt;/button&gt;&lt;p id=&quot;x&quot; hidden&gt;Framed&lt;/p&gt;&lt;script&gt;top.postMessage('ran','*');${MARK.replaceAll("'", '&#39;')}&lt;/script&gt;"></iframe>
<p id="end">The end.</p>`

export function actionFiles(): FixtureFile[] {
  return [
    // No script of `_wsnp/` is needed for the actions; this page loads one all the same, to try to run it.
    { path: 'index.html', type: 'text/html', data: page('Actions', ACTIONS + HOSTILE_SCRIPTS, ''), source: 'generated' },
    { path: 'assets/styles/page.css', type: 'text/css', data: CSS },
    { path: 'assets/images/logo.png', type: 'image/png', data: PNG_1X1 },
    { path: 'assets/scripts/other.js', type: 'text/javascript', data: MARK },
    { path: 'assets/frame.svg', type: 'image/svg+xml', data: `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" onload="${MARK}"><script>${MARK}</script><g data-wsnp-click="toggle #dot"><rect width="20" height="20" fill="teal"/></g><circle id="dot" cx="30" cy="10" r="8" hidden="" /></svg>` },
    { path: '_wsnp/offline.js', type: 'text/javascript', data: MARK, source: 'generated' },
    { path: '_wsnp/module.js', type: 'text/javascript', data: MARK, source: 'generated' },
  ]
}

// ---------------------------------------------------------------- leaving the file

const attribute = (html: string): string => html.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
const AWAY = '<a href="https://example.com/inner">Inner</a> <button type="button" data-wsnp-click="toggle #x">Act</button><p id="x" hidden>Acted</p>'

/** Web links written in the page, and a frame written in it. */
export function linkFiles(): FixtureFile[] {
  const body = `<p><a id="web" href="https://example.com/more">Web</a> <a id="mail" href="mailto:someone@example.com?subject=A%20b">Mail</a>
<a id="blank" href="https://example.com/blank" target="_blank">New window</a> <a id="tel" href="tel:+100">Phone</a>
<a id="around" href="https://example.com/around"><span>A link around <b id="deep">an element</b></span></a></p>
<iframe id="plain" width="400" height="100" srcdoc="${attribute(AWAY)}"></iframe>`
  return [
    { path: 'index.html', type: 'text/html', data: page('Links', body, ''), source: 'generated' },
    { path: 'assets/styles/page.css', type: 'text/css', data: CSS },
  ]
}

/** A page that goes to `to` by itself, `seconds` after it loads. */
export function refreshFiles(to: string, seconds: number): FixtureFile[] {
  return [{ path: 'index.html', type: 'text/html', data: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="${seconds};url=${to}"><title>Leaves</title></head><body><button type="button">Nothing</button></body></html>`, source: 'generated' }]
}
