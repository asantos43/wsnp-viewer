/**
 * Asks the user, before anything of a password-protected snapshot is written to disk or handed to another program unprotected (Save As, a PDF, Print,
 * "Open With", extracting from a ZIP of it). The workbench registers the dialog; a snapshot that is not protected needs no yes.
 */
let asker: ((snapshotId: string) => Promise<boolean>) | null = null
let protectedOnes: ((snapshotId: string) => boolean) | null = null

export const unprotected = {
  set(ask: (snapshotId: string) => Promise<boolean>, isProtected: (snapshotId: string) => boolean): () => void {
    asker = ask
    protectedOnes = isProtected
    return () => {
      if (asker === ask) asker = protectedOnes = null
    }
  },
  /** Whether the snapshot is protected: what the main process is told with the yes, `true`, and only then. */
  is: (snapshotId: string): boolean => protectedOnes?.(snapshotId) ?? false,
  /** True when the user agreed (or no agreement was needed). The main process refuses a protected snapshot that was not confirmed, whatever this says. */
  ask: (snapshotId: string): Promise<boolean> => (asker ? asker(snapshotId) : Promise.resolve(true)),
}
