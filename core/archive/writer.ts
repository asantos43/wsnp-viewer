import fs from 'node:fs'
import type { PassThrough, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import yazl from 'yazl'

export interface WriteEntry {
  name: string
  /**
   * A stream needs `size` (its exact length in bytes) so the entry has no data descriptor. A function that opens the
   * stream is called only when the entry's turn comes, so a large archive is copied one file at a time.
   */
  data: Buffer | string | Readable | (() => Promise<Readable>)
  size?: number
  /** DEFLATE the entry. A stream given as such is always stored; one that is opened on demand may be compressed. Default: false. */
  compress?: boolean
}

// A fixed date keeps the files reproducible.
const MTIME = new Date(Date.UTC(2026, 8, 29, 12, 0, 0))

/**
 * Writes a ZIP as a stream, entries in the order given (so `mimetype` can be first), without
 * ZIP64 and without holding the entries' bytes in memory when they are streams.
 */
export async function writeZip(path: string, entries: WriteEntry[]): Promise<void> {
  const zip = new yazl.ZipFile()
  // A stream that cannot be opened or read fails the whole write.
  zip.on('error', (err: Error) => (zip.outputStream as PassThrough).destroy(err))
  for (const entry of entries) {
    if (typeof entry.data === 'string' || Buffer.isBuffer(entry.data)) {
      const bytes = typeof entry.data === 'string' ? Buffer.from(entry.data) : entry.data
      zip.addBuffer(bytes, entry.name, { compress: entry.compress ?? false, mtime: MTIME })
    } else {
      if (entry.size === undefined) throw new Error(`${entry.name}: a stream entry needs its size`)
      const open = entry.data
      if (typeof open !== 'function') {
        zip.addReadStream(open, entry.name, { compress: false, size: entry.size, mtime: MTIME })
        continue
      }
      zip.addReadStreamLazy(entry.name, { compress: entry.compress ?? false, size: entry.size, mtime: MTIME }, (done) => {
        open().then((stream) => {
          stream.on('error', (err) => zip.emit('error', err))
          done(null, stream)
        }, (err: unknown) => done(err, undefined as unknown as Readable))
      })
    }
  }
  zip.end()
  await pipeline(zip.outputStream, fs.createWriteStream(path))
}
