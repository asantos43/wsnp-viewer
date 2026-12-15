// Synthetic files as PageKeep writes them: image readers, a pager, a slider, a gallery and a frame, each with the marks and
// the recorded data the behaviour modules work from. "Stale" files carry scripts that do nothing, as an older PageKeep
// with a broken module would: a reader that ran a file’s scripts would see them work only once upgraded.
import { fileURLToPath } from 'node:url'
import { loadOfflineLibrary } from '../core/upgrade/library.ts'
import { modulesOf } from '../core/upgrade/plan.ts'
import { makePng, type FixtureFile, type WsnpOptions } from './build.ts'

export const OFFLINE_DIR = fileURLToPath(new URL('../vendor/pagekeep-offline', import.meta.url))

export type Kind = 'linked' | 'stepped' | 'pager' | 'slider' | 'lightbox' | 'frame'

export const PAGEKEEP = { name: 'PageKeep', version: '1.8.0' }

/** The manifest fields of a file captured by PageKeep. */
export const capturedOptions = (kind: Kind, extra: WsnpOptions = {}): WsnpOptions => ({
  title: `Captured ${kind}`,
  url: `https://reader.example/${kind}`,
  ...extra,
  manifest: { generator: PAGEKEEP, ...extra.manifest },
})

const data = (id: string, value: unknown) => `<script type="application/json" id="${id}">${JSON.stringify(value).replace(/</g, '\\u003c')}</script>`
const picture = (n: number) => `assets/images/page${n}.png`
const PICTURES = [picture(1), picture(2), picture(3)]
const COLOURS: [number, number, number][] = [[200, 40, 40], [40, 160, 60], [50, 70, 200]]
const images: FixtureFile[] = COLOURS.map((rgb, i) => ({ path: picture(i + 1), type: 'image/png', data: makePng(300, 400, rgb), url: `https://reader.example/${i + 1}.png` }))

const bar = (at: number) =>
  `${at > 0 ? '<a href="#" id="first" data-snap-seq-page="1">First</a> <a href="#" id="prev" data-snap-seq-page="1" data-snap-seq-step="-1">Previous</a> ' : ''}<button type="button" id="jump" data-snap-seq-jump>Page <span data-snap-seq-current>${at + 1}</span></button> <a href="#" id="next" data-snap-seq-page="2" data-snap-seq-step="1">Next</a>`

const reader = (bars: string) => `${bars}<p><img id="picture" data-snap-sequence src="${picture(1)}" width="300" height="400" alt="Page"></p>`

/** A reader of linked pages: bars that change with the page, a counter and "Jump to page". */
const linked = (options: Record<string, unknown>) =>
  `<div data-snap-seq-bar="0">${bar(0)}</div>${reader('')}${data('snap-sequence', { pictures: PICTURES, start: 0, bars: [0, 1, 2].map((at) => [bar(at)]), jump: null, ...options })}`

/** A reader that turned its pages in place: a list of pages, Next, and a click on the picture. */
const stepped = (options: Record<string, unknown>) =>
  `${reader('<select id="pages" data-snap-seq-select><option>Page 1</option><option>Page 2</option><option>Page 3</option></select> <button type="button" id="next" data-snap-seq-page="2" data-snap-seq-step="1" data-snap-seq-control="0">Next</button>')}${data('snap-sequence', {
    pictures: PICTURES,
    start: 0,
    bars: null,
    jump: null,
    states: [[['turn', null, null, null, []]], [['turn', null, null, null, []]], [['turn last', null, true, 'true', []]]],
    pictureStep: 1,
    modes: null,
    ...options,
  })}`

const item = (n: number) => `<h3 id="item">Item ${n}</h3><button type="button" aria-label="Previous">‹</button> <button type="button" aria-label="Next">›</button>`
const pager = () => `<div data-snap-pager="1">${item(1)}</div>${data('snap-pagers', { 1: { pages: [item(1), item(2), item(3)], start: 0 } })}`

const slider = () => {
  const slide = (n: number) => `<li id="slide${n}" data-snap-part="1:${n - 1}" class="${n === 1 ? 'on' : ''}">Slide ${n}</li>`
  const step = (on: number) => [0, 1, 2].map((n) => [n === on ? 'on' : ''])
  return `<ul data-snap-slider="1">${[1, 2, 3].map(slide).join('')}</ul><button type="button" id="back" data-snap-slider-prev="1">Back</button> <button type="button" id="next" data-snap-slider-next="1">On</button>${data('snap-sliders', { 1: { parts: [step(0), step(1), step(2)], attrs: ['class'], positions: null, arrows: null, start: 0 } })}`
}

const lightbox = () => [1, 2].map((n) => `<a id="thumb${n}" data-snap-lightbox="gallery" href="${picture(n)}" title="Picture ${n}"><img src="${picture(n)}" width="60" height="80" alt="Small ${n}"></a>`).join(' ')

const body: Record<Exclude<Kind, 'frame'>, (options: Record<string, unknown>) => string> = { linked, stepped, pager, slider, lightbox }

const document = (title: string, content: string, script: string | null, comment = '') =>
  `<!DOCTYPE html>\n${comment}<html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>\n${content}\n${script ? `<script src="${script}"></script>` : ''}</body></html>`

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

export interface CapturedPage {
  /** `current` (default) writes what the vendored modules write; `stale`, scripts with the same modules that do nothing. */
  scripts?: 'current' | 'stale'
  /** Extra members of `script#snap-sequence`. */
  sequence?: Record<string, unknown>
}

/** A script as an older PageKeep might have left it: the same modules, doing nothing. */
export function staleScript(current: string): string {
  const names = modulesOf(current) ?? []
  return `/* PageKeep: local scripts that restore this page's ${names.join(', ')} offline. They never use the network. */\n${names.map((n) => `(function ${n}() {})();`).join('\n')}`
}

/** The files of a captured page of this kind; `frame` is a page with the linked reader inside an iframe. */
export function capturedFiles(kind: Kind, page: CapturedPage = {}): FixtureFile[] {
  const library = loadOfflineLibrary(OFFLINE_DIR)
  const comment = `<!-- Saved by PageKeep from https://reader.example/${kind} on 2026-09-29 -->\n`
  const scripts: FixtureFile[] = []
  const scriptFor = (path: string, html: string) => {
    const current = library.offlineScript(html.slice(html.indexOf('<html')))
    scripts.push({ path, type: 'text/javascript', data: page.scripts === 'stale' ? staleScript(current) : current, source: 'generated', compress: true })
  }
  let html: string
  if (kind === 'frame') {
    const inner = document('In the frame', linked(page.sequence ?? {}), '_wsnp/offline-2.js')
    html = document('Captured frame', `<iframe id="inner" width="600" height="600" srcdoc="${escapeAttribute(inner)}"></iframe><details><summary aria-expanded="false">More</summary></details>`, '_wsnp/offline.js', comment)
    scriptFor('_wsnp/offline.js', html)
    scriptFor('_wsnp/offline-2.js', inner)
  } else {
    html = document(`Captured ${kind}`, body[kind](page.sequence ?? {}), '_wsnp/offline.js', comment)
    scriptFor('_wsnp/offline.js', html)
  }
  return [{ path: 'index.html', type: 'text/html', data: html, source: 'generated', compress: true }, ...images, ...scripts]
}
