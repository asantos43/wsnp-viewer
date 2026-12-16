// Synthetic snapshots for the triggers of the basic actions (draft -01, Section 7.3): the examples of the draft, as it writes them, and the cases around them.
// One page each, so that a test starts from the page as recorded. No page loads a script of `_wsnp/`: the actions are applied all the same.
import { type FixtureFile, PNG_1X1 } from './build.ts'
import { MARK } from './behaviours.ts'

const CSS = `body{margin:8px;padding-top:40px;font:16px sans-serif}
[hidden]{display:none}
.chosen{outline:2px solid teal}
.box{width:220px;height:60px;background:#dde;margin:4px 0}
#far{margin-top:80px}`

const page = (title: string, body: string, attributes = ''): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="assets/styles/page.css"></head><body${attributes}>${body}</body></html>`

/** The example of each trigger, as the draft writes it. */
export const DRAFT_EXAMPLES = {
  click: `<button type="button" data-wsnp-click="toggle #more"
        aria-expanded="false" aria-controls="more">Details</button>
<div id="more" hidden>...</div>

<button type="button" data-wsnp-click="previous #pics">Back</button>
<button type="button" data-wsnp-click="next #pics">Next</button>
<div id="pics">
  <img src="assets/images/one.jpg" alt="One">
  <img src="assets/images/two.jpg" alt="Two" hidden>
</div>`,

  change: `<select id="size"
        data-wsnp-change="hide #size-small; hide #size-large;
                          show #size-{value}">
  <option value="">Choose a size</option>
  <option value="small">Small</option>
  <option value="large">Large</option>
</select>
<div id="size-small" hidden>20 cm</div>
<div id="size-large" hidden>40 cm</div>

<label>
  <input type="checkbox" data-wsnp-change="toggle #gift"> A gift
</label>
<div id="gift" hidden>Write the card here.</div>

<fieldset data-wsnp-change="remove-class chosen #tea;
          remove-class chosen #coffee; add-class chosen #{value}">
  <label id="tea">
    <input type="radio" name="drink" value="tea"> Tea</label>
  <label id="coffee">
    <input type="radio" name="drink" value="coffee"> Coffee</label>
</fieldset>`,

  // (The attribute of "body" goes on the element of the page.)
  key: `<div id="pics">
  <img src="assets/images/one.jpg" alt="One">
  <img src="assets/images/two.jpg" alt="Two" hidden>
</div>
<p id="help" hidden>Arrows: pictures. Escape: close this.</p>

<div id="panel" data-wsnp-key="Escape: hide #panel">
  <button type="button">First</button>
  <a href="https://example.org/">Second</a>
</div>`,

  hover: `<ul>
  <li data-wsnp-hover="show #sub; add-class open #products">
    <a id="products" href="products.html">Products</a>
    <ul id="sub" hidden>
      <li><a href="alpha.html">Alpha</a></li>
      <li><a href="beta.html">Beta</a></li>
    </ul>
  </li>
</ul>

<span data-wsnp-hover="show #note">price*</span>
<small id="note" hidden>*per month</small>`,
}

const KEY_BODY = ` data-wsnp-key="ArrowLeft: previous #pics;
                     ArrowRight: next #pics;
                     h: show #help; Escape: hide #help"`

// ---------------------------------------------------------------- more cases for each trigger

const CHANGE_MORE = `<select id="s" data-wsnp-change="hide #pa; hide #pb; show #p{value}">
  <option value="a">a</option><option value="b">b</option><option value="">none</option><option value="x;y">x;y</option><option value="a b">a b</option>
  <option value="a&#x2028;b">line separator</option><option value="q">q</option>
</select>
<i id="pa" hidden>A</i><i id="pb" hidden>B</i><i id="pa b" hidden>w1</i><i id="px;y" hidden>w2</i><i id="pa&#x2028;b" hidden>w3</i><i id="p" hidden>P</i>

<select id="missing" data-wsnp-change="hide #m1; show #nothing; show #m{value}"><option value="a">a</option><option value="b">b</option></select>
<i id="m1">m1</i><i id="mb" hidden>mb</i>
<select id="unknown" data-wsnp-change="hide #u1; frobnicate #u2"><option value="a">a</option><option value="b">b</option></select><i id="u1">u1</i>

<select id="by-value" data-wsnp-change="swap #region #t-{value}"><option value="a">a</option><option value="b">b</option><option value="plain">plain</option></select>
<div id="region">old</div>
<template id="t-a"><b>A</b></template>
<template id="t-b"><b>B</b><script>${MARK}</script><i onclick="${MARK}" id="q">q</i></template>
<i id="t-plain">not a template</i>

<input id="text" data-wsnp-change="show #t{value}"><i id="tx" hidden>tx</i>
<textarea id="area" data-wsnp-change="show #ta"></textarea><i id="ta" hidden>ta</i>

<input id="box1" type="checkbox" value="v1" data-wsnp-change="toggle-class on #{value}"><input id="box2" type="checkbox" data-wsnp-change="toggle-class on #{value}">
<i id="v1"></i><i id="on"></i>

<div data-wsnp-change="show #outer"><div data-wsnp-change="show #inner"><input id="nested" type="checkbox"></div></div><i id="outer" hidden>outer</i><i id="inner" hidden>inner</i>

<form id="form"><input id="reset-box" type="checkbox" data-wsnp-change="toggle #rs"><button id="reset" type="reset">Reset</button></form><i id="rs" hidden>rs</i>

<input id="both" type="checkbox" data-wsnp-click="add-class a #both-target" data-wsnp-change="add-class b #both-target"><i id="both-target"></i>

<input id="scripted" type="checkbox" data-wsnp-change="toggle #sc"><i id="sc" hidden>sc</i>

<button id="click-value" type="button" data-wsnp-click="show #p{value}">click</button><i id="p{value}" hidden>text</i>
<script>${MARK}</script>`

const KEY_MORE = `<div id="g"><i id="g1">1</i><i id="g2" hidden>2</i><i id="g3" hidden>3</i></div>
<i id="a" hidden>a</i><i id="b" hidden>b</i><i id="d" hidden>d</i><i id="bt" hidden>bt</i><i id="op" hidden>op</i><i id="esc" hidden>esc</i>
<input id="field"><textarea id="area"></textarea><select id="select"><option>1</option><option>2</option></select><div id="editable" contenteditable>x</div>
<button id="button" type="button" data-wsnp-click="show #bt">B</button><a id="link" href="#after">L</a>
<div id="operable" role="button" data-wsnp-click="show #op">O</div><div id="plain" tabindex="0">P</div>
<div style="height:2500px">tall</div><p id="after">after</p>`

const KEY_NESTED = `<div id="mid" data-wsnp-key="Enter: show #m"><div id="in" tabindex="0" data-wsnp-key="Enter: show #n; x: show #m">in</div></div>
<div id="bad" tabindex="0" data-wsnp-key="Escape hide #o; Enter: show #nb">bad</div>
<div id="stuck" tabindex="0" data-wsnp-key="Escape: show #nope">stuck</div>
<i id="o">o</i><i id="m" hidden>m</i><i id="n" hidden>n</i><i id="nb" hidden>nb</i>`

const HOVER_MORE = `<div id="h" class="box" data-wsnp-hover="show #a; add-class on #c; toggle #t; next #g; hide #v" aria-expanded="false" aria-controls="a">hover</div>
<div id="far">out</div>
<i id="a" hidden>a</i><i id="c" class="x"></i><i id="t">t</i><i id="v">v</i>
<div id="g"><i id="g1">1</i><i id="g2" hidden>2</i></div>`

const HOVER_LISTS = `<div id="already" class="box" data-wsnp-hover="show #shown; add-class on #has">already</div><i id="shown">shown</i><i id="has" class="on"></i>
<div id="clash" class="box" data-wsnp-hover="show #taken; toggle-class on #flag"><button id="hider" type="button" data-wsnp-click="hide #taken">hide</button></div>
<i id="taken" hidden>taken</i><i id="flag"></i>
<div id="swap" class="box" data-wsnp-hover="swap #r #t; show #sw">swap</div><div id="r">old</div><template id="t">new</template><i id="sw" hidden>sw</i>
<div id="bad" class="box" data-wsnp-hover="show #b1; frobnicate #b1">bad</div><i id="b1" hidden>b1</i>
<div id="gone" class="box" data-wsnp-hover="show #g1; show #nothing">gone</div><i id="g1" hidden>g1</i>
<div id="far">out</div>`

const HOVER_KEYBOARD = `<a id="first" href="#f">first</a>
<div id="h" class="box" data-wsnp-hover="show #a; add-class on #c"><a id="in" href="#i">in</a> <button id="in2" type="button">b</button></div>
<a id="after" href="#z">after</a>
<div id="click-focus" class="box" data-wsnp-hover="show #f"><button id="cf" type="button">click me</button></div>
<div id="far">out</div>
<i id="a" hidden>a</i><i id="c"></i><i id="f" hidden>f</i>`

const HOVER_TABINDEX = `<div id="plain" data-wsnp-hover="show #a">text</div>
<div id="holds" data-wsnp-hover="show #a"><a href="#x">link</a></div>
<div id="buttons" data-wsnp-hover="show #a"><button type="button">b</button></div>
<div id="hidden-inside" data-wsnp-hover="show #a"><button type="button" hidden>b</button></div>
<div id="minus" tabindex="-1" data-wsnp-hover="show #a">minus</div>
<a id="link" href="#x" data-wsnp-hover="show #a">link</a>
<div id="invalid" data-wsnp-hover="frobnicate #a">invalid</div>
<div id="with-swap" data-wsnp-hover="swap #r #t">with swap</div><div id="r"></div><template id="t">x</template>
<div id="late" data-wsnp-hover="show #a"><button id="late-button" type="button" hidden>x</button></div>
<button id="reveal" type="button" data-wsnp-click="swap #r #t2">Put in</button><template id="t2"><span id="made" data-wsnp-hover="show #a">made</span></template>
<i id="a" hidden>a</i>`

const HOVER_ESCAPE = `<div id="h" class="box" data-wsnp-hover="show #a" data-wsnp-key="Escape: hide #a">menu <a href="#x">link</a></div><i id="a" hidden>a</i>
<div id="far">out</div>`

const HOVER_TAP = `<div id="h" class="box" data-wsnp-hover="show #a; add-class on #c"><span id="inside">inside</span></div>
<div id="far">out</div>
<div id="with-button" class="box" data-wsnp-hover="show #b1"><button id="tap-button" type="button" data-wsnp-click="show #b2">b</button></div>
<i id="a" hidden>a</i><i id="c"></i><i id="b1" hidden>b1</i><i id="b2" hidden>b2</i>`

const LIMITS = `<div id="d" class="box" data-wsnp-hover="show #a">hover</div><i id="a" hidden>a</i>
<iframe id="inline" width="300" height="100" srcdoc="&lt;div id=&quot;h&quot; data-wsnp-hover=&quot;show #x&quot; style=&quot;width:200px;height:60px&quot;&gt;hover&lt;/div&gt;&lt;p id=&quot;x&quot; hidden&gt;Framed&lt;/p&gt;"></iframe>
<iframe id="boxed" sandbox="" width="300" height="100" srcdoc="&lt;div id=&quot;h&quot; data-wsnp-hover=&quot;show #x&quot; style=&quot;width:200px;height:60px&quot;&gt;hover&lt;/div&gt;&lt;p id=&quot;x&quot; hidden&gt;Framed&lt;/p&gt;"></iframe>`

export function triggerFiles(): FixtureFile[] {
  const pages: Record<string, string> = {
    'index.html': page('Triggers', '<h1>Triggers</h1>'),
    'click.html': page('Click', DRAFT_EXAMPLES.click),
    'change.html': page('Change', DRAFT_EXAMPLES.change),
    'key.html': page('Key', DRAFT_EXAMPLES.key, KEY_BODY),
    'hover.html': page('Hover', DRAFT_EXAMPLES.hover),
    'change-more.html': page('Change more', CHANGE_MORE),
    'key-more.html': page('Key more', KEY_MORE, ' data-wsnp-key="Enter: show #a; Space: show #b; ArrowDown: next #g; a: show #d; Escape: show #esc; q: show #nothing; 1: hide #g1"'),
    'key-nested.html': page('Key nested', KEY_NESTED, ' data-wsnp-key="Escape: hide #o"'),
    'key-invalid.html': page('Key invalid', '<i id="a" hidden>a</i><div id="plain" tabindex="0">p</div>', ' data-wsnp-key="a: show #a; B: show #a"'),
    'key-repeat.html': page('Key repeat', '<div id="g"><i>1</i><i hidden>2</i><i hidden>3</i></div><div id="plain" tabindex="0">p</div><div style="height:2500px">tall</div>', ' data-wsnp-key="ArrowDown: next #g"'),
    'key-sets.html': page('Key sets', '<i id="a" hidden>a</i><i id="b">b</i><i id="c"></i><i id="d" hidden>d</i><div id="plain" tabindex="0">p</div>', ' data-wsnp-key="Enter,Space,b: show #a; hide #b; add-class on #c; a: show #d"'),
    'key-all-or-nothing.html': page('Key all or nothing', '<i id="a" hidden>a</i><i id="b" hidden>b</i><div id="plain" tabindex="0">p</div>', ' data-wsnp-key="a: show #a; hide #nothing; b: show #b"'),
    'hover-more.html': page('Hover more', HOVER_MORE),
    'hover-lists.html': page('Hover lists', HOVER_LISTS),
    'hover-keyboard.html': page('Hover keyboard', HOVER_KEYBOARD),
    'hover-tabindex.html': page('Hover tabindex', HOVER_TABINDEX),
    'hover-escape.html': page('Hover escape', HOVER_ESCAPE),
    'hover-tap.html': page('Hover tap', HOVER_TAP),
    'limits.html': page('Limits', LIMITS),
    // A trigger a reader does not know, and a value it does not fully know: the page stays as recorded.
    'unknown.html': page('Unknown', `<button id="b" type="button" data-wsnp-click="show #a; frobnicate #a">b</button><button id="c" type="button" data-wsnp-click="show #a" data-wsnp-press="show #a">c</button>
<div id="d" class="box" data-wsnp-focus="show #a" data-wsnp-hover="show #a; frobnicate #a">d</div><i id="a" hidden>a</i><div id="plain" tabindex="0">p</div>`, ' data-wsnp-key="x: show #a; Tab: show #a"'),
  }
  return [
    ...Object.entries(pages).map(([path, data]) => ({ path, type: 'text/html', data })),
    { path: 'assets/styles/page.css', type: 'text/css', data: CSS },
    ...['one', 'two'].map((name) => ({ path: `assets/images/${name}.jpg`, type: 'image/jpeg', data: PNG_1X1 })),
    { path: 'products.html', type: 'text/html', data: page('Products', '<p>Products page</p>') },
  ]
}
