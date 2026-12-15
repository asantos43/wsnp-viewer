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
  /** The earlier manifest cannot be read. */
  unreadable?: boolean
}
