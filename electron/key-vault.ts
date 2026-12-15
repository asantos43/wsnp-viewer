// What protects the private half of the viewer's signing key: Electron's safeStorage (the keyring on Linux, the Keychain on
// macOS, DPAPI on Windows). Only the main process uses it.
import { safeStorage } from 'electron'
import { linuxProtection, type KeyVault } from '../core/upgrade/signing-key.ts'

export const systemVault: KeyVault = {
  async protection() {
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return 'none'
      if (process.platform !== 'linux') return 'os'
      // Without a keyring Linux still "encrypts", with a key built into the program: the sample says which it was.
      return linuxProtection(safeStorage.getSelectedStorageBackend(), await safeStorage.encryptStringAsync('wsnp'))
    } catch {
      return 'none'
    }
  },
  encrypt: (plain) => safeStorage.encryptStringAsync(plain),
  decrypt: (data) => safeStorage.decryptStringAsync(data),
}
