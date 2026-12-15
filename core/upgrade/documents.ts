// What the upgrade reads and changes in a page saved by PageKeep: the documents it holds (frames are `iframe srcdoc`),
// which offline scripts each one loads, and the options of the image reader.
import { parse, parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import type { ReaderOptions } from './types.ts'

type Node = DefaultTreeAdapterMap['node']
type Element = DefaultTreeAdapterMap['element']

export const OFFLINE_SCRIPT = /^_wsnp\/offline(-\d+)?\.js$/

/** One document of the page: the page itself or a frame in it. */
export interface PageDocument {
  /** From its `<html` on: what PageKeep gave `offlineScript`. */
  html: string
  /** The offline scripts it loads, by path. */
  scripts: string[]
}

const attr = (el: Element, name: string) => el.attrs.find((a) => a.name === name)?.value

function childrenOf(node: Node): Node[] {
  const own: Node[] = 'childNodes' in node ? node.childNodes : []
  // What is in a `<template>` is in its content, not among its children.
  return 'content' in node ? [...own, ...(node as unknown as { content: { childNodes: Node[] } }).content.childNodes] : own
}

/** Every element under `root`, in document order, without recursion (a saved page can be very deep). */
function elementsOf(root: Node): Element[] {
  const found: Element[] = []
  const stack: Node[] = [root]
  while (stack.length) {
    const node = stack.pop() as Node
    if ('tagName' in node) found.push(node)
    const children = childrenOf(node)
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
  }
  return found
}

const textOf = (el: Element) => el.childNodes.map((c) => ('value' in c ? c.value : '')).join('')
const isData = (el: Element) => el.tagName === 'script' && /json/i.test(attr(el, 'type') ?? '')

/** Every string in a parsed JSON value. */
function stringsOf(value: unknown, into: string[]): string[] {
  if (typeof value === 'string') into.push(value)
  else if (typeof value === 'object' && value !== null) for (const inner of Object.values(value)) stringsOf(inner, into)
  return into
}

/**
 * The page and every frame in it. Frames are looked for in the markup and in what the capture recorded to be put back
 * later (the `script#snap-…` data holds HTML: a frame of a pager's second item is only there).
 */
export function documentsOf(page: string): PageDocument[] {
  const documents: PageDocument[] = []
  const queue: string[] = [page]
  while (queue.length) {
    const html = queue.shift() as string
    const at = html.search(/<html[\s>]/i)
    const document: PageDocument = { html: at < 0 ? html : html.slice(at), scripts: [] }
    documents.push(document)
    const roots: Node[] = [parse(html)]
    while (roots.length) {
      for (const el of elementsOf(roots.shift() as Node)) {
        if (el.tagName === 'iframe') {
          const inner = attr(el, 'srcdoc')
          if (inner !== undefined) queue.push(inner)
        }
        if (el.tagName !== 'script') continue
        const src = attr(el, 'src')
        if (src !== undefined && OFFLINE_SCRIPT.test(src)) document.scripts.push(src)
        if (!isData(el) || !(attr(el, 'id') ?? '').startsWith('snap-')) continue
        let data: unknown
        try {
          data = JSON.parse(textOf(el))
        } catch {
          continue
        }
        for (const text of stringsOf(data, [])) if (text.includes('_wsnp/offline')) roots.push(parseFragment(text))
      }
    }
  }
  return documents
}

/** Writes a value as `srcdoc` was written: `<` and `>` are escaped only when the original escaped them. */
function escapeAttribute(value: string, original: string): string {
  const escaped = value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/ /g, '&nbsp;').replace(/\r/g, '&#13;')
  return original.includes('&lt;') || original.includes('&gt;') ? escaped.replace(/</g, '&lt;').replace(/>/g, '&gt;') : escaped
}

export interface ReaderEdit {
  /** The page with the options asked for; the very same string when nothing had to change. */
  html: string
  /** What the page had, or null when it has no image reader. */
  reader: ReaderOptions | null
}

/**
 * Reads the options of the image reader in the page and its frames and, when `want` asks for others, writes them. Only
 * the text of `script#snap-sequence` (and the `srcdoc` that holds it) changes: every other byte of the page stays.
 */
export function editReader(page: string, want: Partial<ReaderOptions> = {}): ReaderEdit {
  let reader: ReaderOptions | null = null
  const edit = (html: string, depth: number): string => {
    if (!html.includes('snap-sequence') || depth > 16) return html
    const splices: { start: number; end: number; text: string }[] = []
    for (const el of elementsOf(parse(html, { sourceCodeLocationInfo: true }))) {
      if (el.tagName === 'iframe') {
        const inner = attr(el, 'srcdoc')
        const at = el.sourceCodeLocation?.attrs?.srcdoc
        if (inner === undefined || !at) continue
        const edited = edit(inner, depth + 1)
        if (edited !== inner) splices.push({ start: at.startOffset, end: at.endOffset, text: `srcdoc="${escapeAttribute(edited, html.slice(at.startOffset, at.endOffset))}"` })
        continue
      }
      if (!isData(el) || attr(el, 'id') !== 'snap-sequence') continue
      const start = el.sourceCodeLocation?.startTag?.endOffset
      const end = el.sourceCodeLocation?.endTag?.startOffset
      if (start === undefined || end === undefined) continue
      let data: Record<string, unknown>
      try {
        const parsed: unknown = JSON.parse(html.slice(start, end))
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue
        data = parsed as Record<string, unknown>
      } catch {
        continue
      }
      const has = { rtl: data.direction === 'rtl', pictureSides: data.pictureSides === true }
      reader = { rtl: (reader?.rtl ?? false) || has.rtl, pictureSides: (reader?.pictureSides ?? false) || has.pictureSides }
      const rtl = want.rtl ?? has.rtl
      const pictureSides = want.pictureSides ?? has.pictureSides
      if (rtl === has.rtl && pictureSides === has.pictureSides) continue
      // At the end of the object, in PageKeep's order; an option that is off has no member.
      delete data.direction
      delete data.pictureSides
      if (rtl) data.direction = 'rtl'
      if (pictureSides) data.pictureSides = true
      splices.push({ start, end, text: JSON.stringify(data).replace(/</g, '\\u003c') })
    }
    return splices.sort((a, b) => b.start - a.start).reduce((out, s) => out.slice(0, s.start) + s.text + out.slice(s.end), html)
  }
  const html = edit(page, 0)
  return { html, reader }
}
