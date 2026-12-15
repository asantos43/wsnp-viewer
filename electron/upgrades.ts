// The upgrade of snapshots as the main process does it: the viewer's signing key, the vendored PageKeep modules and the
// system trash, put together for core/upgrade. The interface names a file by a snapshot it has open or by a token.
import path from 'node:path'
import { app, shell } from 'electron'
import { loadOfflineLibrary, type OfflineLibrary } from '../core/upgrade/library.ts'
import { UpgradeSession, type SessionContext } from '../core/upgrade/session.ts'
import { SigningKey } from '../core/upgrade/signing-key.ts'
import type { UpgradeChoice, UpgradeInspection, UpgradeListing, UpgradeOutcome } from '../core/upgrade/types.ts'
import { inspectUpgrade } from '../core/upgrade/upgrade.ts'
import { systemVault } from './key-vault.ts'

export class Upgrades {
  private readonly key: SigningKey
  private readonly isTrusted: (fingerprint: string) => boolean
  private readonly release: (file: string) => Promise<void>
  private library?: OfflineLibrary
  private session?: UpgradeSession

  /** `release` closes what holds a file open before it is replaced. */
  constructor(keyFile: string, isTrusted: (fingerprint: string) => boolean, release: (file: string) => Promise<void>) {
    this.key = new SigningKey(keyFile, systemVault)
    this.isTrusted = isTrusted
    this.release = release
  }

  /** The fingerprint of this viewer's key, when it has made one. Reads no secret. */
  ownFingerprint(): Promise<string | undefined> {
    return this.key.fingerprint()
  }

  private context(): SessionContext {
    // Loaded at the first use, from the application's own files: never bundled (see core/upgrade/library.ts).
    this.library ??= loadOfflineLibrary(path.join(app.getAppPath(), 'vendor', 'pagekeep-offline'))
    return {
      library: this.library,
      generator: { name: 'WSNP Viewer', version: app.getVersion() },
      trust: { ownFingerprint: () => this.key.fingerprint(), isTrusted: this.isTrusted },
      signer: () => this.key.signer(),
      keyProtection: () => this.key.protection(),
      trash: (file) => shell.trashItem(file),
      release: this.release,
    }
  }

  /** What one file is (for the bar above an open snapshot). Asks nothing of the system's keyring. */
  async check(file: string): Promise<UpgradeInspection> {
    const inspection = await inspectUpgrade(file, this.context())
    if (inspection.status === 'refused') return inspection
    const { manifest: _, ...shown } = inspection
    return shown
  }

  plan(paths: string[], truncated = false): Promise<UpgradeListing> {
    this.session ??= new UpgradeSession(this.context())
    return this.session.plan(paths, truncated)
  }

  async run(token: string, choice: UpgradeChoice): Promise<UpgradeOutcome> {
    return this.session ? this.session.run(token, choice) : { state: 'failed', step: 'changed' }
  }
}
