import { describe, expect, test } from 'vitest'
import { capturedFiles } from '../../fixtures/captured.ts'
import { documentsOf, editReader } from './documents.ts'

const page = (kind: Parameters<typeof capturedFiles>[0], sequence?: Record<string, unknown>) => String(capturedFiles(kind, { sequence }).find((f) => f.path === 'index.html')!.data)
const dataOf = (html: string) => JSON.parse(/<script type="application\/json" id="snap-sequence">(.*?)<\/script>/s.exec(html)![1]) as Record<string, unknown>

describe("the image reader's options", () => {
  test('a page nothing is asked of is the very same text', () => {
    const html = page('linked')
    expect(editReader(html).html).toBe(html)
    expect(editReader(html, { rtl: false, pictureSides: false }).html).toBe(html)
    expect(editReader(html).reader).toEqual({ rtl: false, pictureSides: false })
    expect(editReader(page('pager'), { rtl: true })).toEqual({ html: page('pager'), reader: null })
  })

  test('ticking writes the members and unticking takes them out; nothing else changes', () => {
    const html = page('linked')
    const both = editReader(html, { rtl: true, pictureSides: true }).html
    expect(dataOf(both)).toEqual({ ...dataOf(html), direction: 'rtl', pictureSides: true })
    expect(both.replace(/,"direction":"rtl","pictureSides":true/, '')).toBe(html)
    expect(editReader(both).reader).toEqual({ rtl: true, pictureSides: true })
    expect(editReader(both, { rtl: false, pictureSides: false }).html).toBe(html)
    expect(editReader(both, { rtl: false }).reader).toEqual({ rtl: true, pictureSides: true })
    expect(dataOf(editReader(both, { rtl: false }).html)).toEqual({ ...dataOf(html), pictureSides: true })
  })

  test('a reader in a frame is edited inside its srcdoc', () => {
    const html = page('frame')
    const edited = editReader(html, { rtl: true }).html
    expect(edited).not.toBe(html)
    expect(editReader(edited).reader).toEqual({ rtl: true, pictureSides: false })
    expect(editReader(edited, { rtl: false }).html).toBe(html)
    const [outer, inner] = documentsOf(edited)
    expect(outer.scripts).toEqual(['_wsnp/offline.js'])
    expect(inner.scripts).toEqual(['_wsnp/offline-2.js'])
    expect(inner.html).toContain('"direction":"rtl"')
  })

  test('a frame recorded to be put back later is found too', () => {
    const inner = '<!DOCTYPE html><html><body><script src="_wsnp/offline-3.js"></script></body></html>'
    const item = `<iframe srcdoc="${inner.replace(/"/g, '&quot;')}"></iframe>`
    const html = `<html><body><div data-snap-pager="1"></div><script type="application/json" id="snap-pagers">${JSON.stringify({ 1: { pages: [item], start: 0 } }).replace(/</g, '\\u003c')}</script></body></html>`
    expect(documentsOf(html).map((d) => d.scripts)).toEqual([[], ['_wsnp/offline-3.js']])
  })
})
