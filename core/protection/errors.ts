/** Why a protected file was not opened (`code` is stable; `message` is for the log, never the password). */
export class ProtectionError extends Error {
  readonly code: 'wrong-password' | 'damaged' | 'layout' | 'version' | 'iterations' | 'too-large'

  constructor(code: ProtectionError['code'], message: string) {
    super(message)
    this.name = 'ProtectionError'
    this.code = code
  }
}
