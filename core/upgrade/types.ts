// What the upgrade of a snapshot says to the rest of the app: plain data only (the interface imports these types).

/** The two options of an image reader (`script#snap-sequence`), as PageKeep records them. */
export interface ReaderOptions {
  /** `"direction": "rtl"`: the reader reads right to left. */
  rtl: boolean
  /** `"pictureSides": true`: a click on the left half of the picture goes back. */
  pictureSides: boolean
}

/** Why a file is not upgraded, as a stable code; the words are the interface's. */
export type RefusalCode =
  /** The file does not pass the checks of the format (structure, hashes, sizes). */
  | 'invalid'
  | 'altered'
  | 'bad-signature'
  | 'protected'
  | 'application'
  /** A ZIP saved by PageKeep: it is saved as a .wsnp first. */
  | 'zip'
  | 'converted'
  | 'not-pagekeep'
  /** Written by a PageKeep newer than the one this viewer carries. */
  | 'newer'
  /** The reader has an option the vendored module does not know. */
  | 'unsupported-option'
  | 'modules-lost'
  | 'unknown-script'
  | 'unreferenced'
  | 'bad-record'
  | 'too-large'
  | 'unreadable'

export interface Refusal {
  reason: RefusalCode
  /** A name, a version or a list, for the message and the log. */
  detail?: string
}

/** Who signed the file as it is now, as far as this computer knows. */
export type CurrentSigner = 'own' | 'trusted' | 'untrusted' | 'unsigned'

/** How well this computer can keep the viewer's private key: `weak` is a file any program of the user can read. */
export type KeyProtection = 'os' | 'weak' | 'none'

/** What a record of the earlier capture (`_wsnp/original/`) lets a reader say, and nothing more (the specification, "Upgrading a Snapshot"). */
export interface OriginInfo {
  /** Only when the earlier signature checks against the earlier manifest. */
  signer?: { fingerprint: string; fingerprintShort: string }
  /** Files of the earlier manifest whose path and SHA-256 the file still lists, out of `total`. */
  matching: number
  total: number
  /** The record has a signature of the earlier manifest (which may or may not check). */
  wasSigned: boolean
  /** The earlier manifest cannot be read. */
  unreadable?: boolean
}

/** What a file is, before anything is done to it. */
export type UpgradeInspection =
  | ({ status: 'refused' } & Refusal)
  | {
      /** `current`: the file has the scripts the viewer would write (an image reader's options can still be changed). */
      status: 'ready' | 'current'
      title: string
      /** The file's offline scripts are not the ones the viewer would write. */
      outdated: boolean
      /** The image reader's options as the file has them; null when it has no image reader. */
      reader: ReaderOptions | null
      signer: CurrentSigner
      /** The signer's fingerprint as people read it. */
      fingerprint?: string
    }

/** One file of an upgrade the interface is preparing: `token` stands for it, so the interface never names a path. */
export type UpgradeItem = { token: string; name: string } & UpgradeInspection

export interface UpgradeListing {
  items: UpgradeItem[]
  /** How the viewer's signing key is kept, or would be. */
  keyProtection: KeyProtection
  /** Which of an image reader's options the viewer's scripts know. */
  supports: ReaderOptions
  /** The folder had more files than are listed. */
  truncated: boolean
}

/** What the user chose for one file. */
export interface UpgradeChoice {
  /** The user accepted that the new signature attests only the upgrade (the file is unsigned or its signer not trusted). */
  acceptUntrusted: boolean
  options?: Partial<ReaderOptions>
}

export type UpgradeStep = 'consent' | 'changed' | 'key-unavailable' | 'key-locked' | 'write' | 'check' | 'trash' | 'rename'

export type UpgradeOutcome =
  | { state: 'upgraded' }
  | { state: 'current' }
  | ({ state: 'refused' } & Refusal)
  /** Something went wrong and the old file is where it was, except for `rename`: then it is in the trash and the new one is at `kept`. */
  | { state: 'failed'; step: UpgradeStep; detail?: string; kept?: string }
