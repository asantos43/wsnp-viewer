// Stands in for Electron's safeStorage in the unit tests: it scrambles, so a test can tell the key is not stored as it is.
import type { KeyVault } from '../core/upgrade/signing-key.ts'
import type { KeyProtection } from '../core/upgrade/types.ts'

export function testVault(protection: KeyProtection = 'os'): KeyVault {
  const flip = (bytes: Buffer) => Buffer.from(bytes.map((b) => b ^ 0x5a))
  return {
    protection: async () => protection,
    encrypt: async (plain) => flip(Buffer.from(plain)),
    decrypt: async (data) => ({ result: flip(data).toString(), shouldReEncrypt: false }),
  }
}
