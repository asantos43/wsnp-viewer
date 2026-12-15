#!/usr/bin/env node
// Copies PageKeep's offline behaviour modules into vendor/pagekeep-offline/, byte for byte, and records where they came from
// (VENDORED.json: repository, commit, ref, version and the SHA-256 of every file). "Upgrade…" writes these modules into snapshots.
//
//   node scripts/sync-offline.mjs <PageKeep clone> [ref]      copy from a ref of the clone (default: origin/main)
//   node scripts/sync-offline.mjs --check [<PageKeep clone>]  the copy is what VENDORED.json says; with a clone, also what its commit holds
//
// The files are read from git, not from the clone's working tree, so what is recorded is what was committed. Never edit them here:
// they are written into files through Function.prototype.toString(), and must be the source PageKeep ships (docs/DEVELOPMENT.md).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPOSITORY = 'https://github.com/asantos43/webpage-snapshot'
const SOURCE = 'page-snapshot-extension/lib/offline'
const MANIFEST = 'page-snapshot-extension/manifest.json'
const TARGET = fileURLToPath(new URL('../vendor/pagekeep-offline', import.meta.url))
const RECORD = 'VENDORED.json'

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const git = (clone, ...args) => execFileSync('git', ['-C', clone, ...args], { maxBuffer: 16 * 1024 * 1024 })

/** The files of the module folder at a commit, and the licence they are under: name -> bytes. */
function filesAt(clone, commit) {
  const names = git(clone, 'ls-tree', '--name-only', commit, `${SOURCE}/`).toString().split('\n').filter(Boolean)
  if (!names.length) throw new Error(`nothing in ${SOURCE} at ${commit}`)
  const files = new Map(names.map((path) => [path.slice(SOURCE.length + 1), git(clone, 'show', `${commit}:${path}`)]))
  files.set('LICENSE', git(clone, 'show', `${commit}:LICENSE`))
  return files
}

function sync(clone, ref) {
  const commit = git(clone, 'rev-parse', '--verify', `${ref}^{commit}`).toString().trim()
  const files = filesAt(clone, commit)
  const version = JSON.parse(git(clone, 'show', `${commit}:${MANIFEST}`)).version
  rmSync(TARGET, { recursive: true, force: true })
  mkdirSync(TARGET, { recursive: true })
  const hashes = {}
  for (const name of [...files.keys()].sort()) {
    writeFileSync(join(TARGET, name), files.get(name))
    hashes[name] = sha256(files.get(name))
  }
  writeFileSync(join(TARGET, RECORD), JSON.stringify({ repository: REPOSITORY, path: SOURCE, ref, commit, version, files: hashes }, null, 2) + '\n')
  console.log(`vendored ${files.size} files of PageKeep ${version} at ${commit} (${ref})`)
}

function check(clone) {
  const record = JSON.parse(readFileSync(join(TARGET, RECORD), 'utf8'))
  const problems = []
  const present = readdirSync(TARGET).filter((name) => name !== RECORD)
  for (const name of present) if (!(name in record.files)) problems.push(`${name}: not in ${RECORD}`)
  for (const [name, hash] of Object.entries(record.files)) {
    if (!present.includes(name)) problems.push(`${name}: missing`)
    else if (sha256(readFileSync(join(TARGET, name))) !== hash) problems.push(`${name}: changed since it was vendored`)
  }
  if (clone) {
    const source = filesAt(clone, record.commit)
    for (const [name, bytes] of source) if (record.files[name] !== sha256(bytes)) problems.push(`${name}: not what ${record.commit} holds`)
    for (const name of Object.keys(record.files)) if (!source.has(name)) problems.push(`${name}: not in ${record.commit}`)
  }
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log(`vendor/pagekeep-offline is PageKeep ${record.version} at ${record.commit}`)
}

const [first, second] = process.argv.slice(2)
if (first === '--check') check(second && resolve(second))
else if (first) sync(resolve(first), second ?? 'origin/main')
else {
  console.error('usage: node scripts/sync-offline.mjs <PageKeep clone> [ref] | --check [<PageKeep clone>]')
  process.exit(1)
}
