# Security

## Reporting a vulnerability

Please **do not open a public issue** for a vulnerability. Use GitHub's private report: <https://github.com/asantos43/wsnp-viewer/security/advisories/new>
(the repository's **Security** tab › **Report a vulnerability**). Say which version, which system, and how to reproduce it; a synthetic file that shows it is best. **Never attach a real capture or a
private file.** You will get an answer, and a fix goes out as a new release with the report credited, unless you prefer not.

## Supported versions

The latest release. Fixes are not backported.

## The threat model in short

The viewer opens files that other people made. A `.wsnp` (and, later, a `.wsnpx`, or a ZIP saved by PageKeep) is treated as **hostile**: it may hold a page that tries to reach the network, a
script that tries to reach the interface or another snapshot, a manifest that lies, or an archive built to exhaust memory.

| The file tries to… | What stops it |
| --- | --- |
| Load anything from the internet, or send something | The page runs under a strict Content Security Policy (`default-src 'self' data:; script-src 'none'; style-src 'self' 'unsafe-inline' data:`), **and** every request that is not the interface's own or the snapshot asking for itself is cancelled by the session below the page. Two independent layers, both tested with a page that tries sixteen ways. |
| Read the interface, its storage, or another snapshot | Each snapshot is an `<iframe sandbox="allow-scripts">` without `allow-same-origin`: an opaque origin, no storage, no access to the parent. A snapshot's id is unguessable, and a request for another snapshot's files is cancelled. A frame the page writes itself (`srcdoc`) asks for files as the document that holds it, and gets no more than it. |
| Call the application (Node, files, the operating system) | The window has no Node, context isolation, and a preload that offers a handful of calls; only the window's own top frame can use them (a snapshot's frame has no preload, and is refused anyway). Paths and ids are validated in the main process. |
| Get out by another road: WebRTC, or the look-up of a name | WebRTC is not a request, so neither layer of the first row sees it. Every session that renders what is in a snapshot (the window, and the views that print and export) keeps WebRTC off direct UDP and sends its TCP to a proxy that leads nowhere, and the application looks up no name at all (`electron/seal.ts`); the answers that carry a snapshot's files turn DNS prefetching off as well. Tested with servers of this computer and with Chromium's net log (`e2e/webrtc.spec.ts`). |
| Run its own scripts | **No script a file carries runs**: not one of `_wsnp/`, not another `.js`, not an inline script, an event handler attribute or a `javascript:` address. The policy of every response is `script-src 'none'`. What a page does on a click is done by the viewer's own code (the standard behaviours and the basic actions of the specification), which the main process puts in each frame of a snapshot; it acts only on the markup it knows, puts recorded HTML in as markup with scripts, handlers, `base`, `meta`, `object` and `embed` taken out, and asks for no permission and no network. |
| Navigate the window away, open windows, download | Navigation of a snapshot's frames to anything but a file of the same snapshot is cancelled. A web or mail address (`http`, `https`, `mailto`) goes to the default browser only when it is the address of the link the user clicked, so a page that goes somewhere by itself (`<meta http-equiv="refresh">`, a redirect) opens nothing. Windows and downloads are denied. The interface loads only as the window itself: the session and the navigation guard refuse it to a frame, on top of the page policies that already block it. |
| Lie about its size, or be a zip bomb | The reader checks every entry against the size its ZIP directory declares (in `read` and at the end of a stream) and refuses a file whose size is over a limit before reading a byte; a manifest over 64 MB is refused unread; ZIP64, ZIP encryption, unsafe and clashing names are refused. |
| Be edited after it was written | The SHA-256 and size of every file are checked against the manifest, and a signed manifest against its signature: a snapshot that fails is **not valid** and its page is held back. See [`MANIFEST-SIGNING.md`](https://github.com/asantos43/wsnp-format/blob/main/MANIFEST-SIGNING.md) for what a signature proves and what it does not. |
| Hold a ZIP that writes outside the folder it is extracted to, or that is a bomb | A ZIP inside a snapshot is read in memory (at most 256 MB) and extracted only when the user asks, to a folder the user chose. A name that is absolute, has a drive, `..`, a backslash or a NUL is listed as unsafe and never written (`safeRelative` in `core/zip.ts`, with the path checked again to be inside the folder); links are never created or followed; nothing is overwritten (the new file is numbered); characters Windows forbids become `_`; a ZIP that declares more than 8 GB is refused before anything is written, and a stream that delivers more than it declared is cut. Tested with hostile names, links and sizes (`core/zip.test.ts`, `e2e/zip.spec.ts`). |
| Reach the clipboard, the printer or the page through the find and print calls | They are calls of the interface's top frame only, with validated arguments (a snapshot id, a query of at most 1 000 characters, a text of at most 16 MB). The page's text is searched and its selection read by running a fixed script in its frame; nothing the page says is run by the viewer. A page is printed from a view of its own with the same isolation and no network, and a text or a picture from a window with no script and a policy that allows only its own data. |
| Be a PageKeep ZIP with scripts, handlers or references to the network | The conversion removes them (docs/PAGEKEEP-ZIP.md, section 3) and the result is shown under the same policy as any snapshot; **Save as .wsnp** only delivers a file that passes the viewer's validator, after every file's SHA-256 and the page scans. The temporary file is in a folder of its own, and is deleted when the snapshot closes. |
| Get another application to run it (Open With…) | Only a read-only copy of one file, in a folder of its own, is handed to the application the user picks in the system's own chooser; a name that could run as a program (`.exe`, `.bat`, `.sh`, `.desktop`, `.jar`, `.lnk`…) is refused before anything is written, names are reduced to their last part with no separators or control characters, and the copy is removed at quit (and a stale one at start). On Linux only an application that the viewer's own dialog listed (from the desktop's `.desktop` files) can be launched, by the id the dialog gave, and only with the copy made for it. |
| Use the script the viewer runs in a page (the zoom keys, the wheel, the link under the pointer) | It is a fixed text (`core/frameScript.ts`) run by the main process in the frame of a snapshot after it loads; it only listens for the zoom keys, the wheel with Control and the pointer over links, and posts a message to the interface, which accepts it only from the frame of the page on screen and only if it says a direction, a turn of the wheel, or an address (cut at 2000 characters) with a place. The address is drawn as plain text by the interface. A page can post the same messages, and all that comes of it is its own tab zooming, or a tooltip with its own words beside the pointer. |
| Get a new, trusted-looking signature for altered content, by being upgraded | An upgrade checks every file's SHA-256 and size and the signature first, and refuses a file that fails; an unsigned file, or one signed by a key that is not trusted, needs the user's confirmation. The viewer's signature is always shown as "upgraded here", with the original signer (or none) beside it, never as a trusted capture. The new file is checked again before the old one is moved to the system trash; nothing is deleted for good. |
| Use the upgrade to run code in the application, or to write elsewhere | The scripts written into a file come only from the viewer's own vendored copy of PageKeep's modules (`vendor/pagekeep-offline`); nothing in the file is executed, and the page is read as text. The interface names a file by the snapshot it has open or by a token the main process gave for a file the user picked, never by a path. |
| Be a PDF with scripts | pdf.js draws it inside the interface with no scripting object: nothing of the PDF runs, and nothing is fetched. |

**Not covered:** a computer that is already compromised; a signer who signs a page they faked before capturing it (a signature says which key signed, not who, nor that the page was true); a
file altered while it was unsigned and then upgraded (the signature attests the upgrade only, and says so); a vulnerability in Chromium or Electron (see below).

## The viewer's signing key

The viewer signs the files it upgrades with an Ed25519 key of its own, one per installation (`signing-key.json` in the profile). The private half is encrypted with Electron's `safeStorage` (the keyring
on Linux, the Keychain on macOS, DPAPI on Windows), is opened only in the main process, and never reaches the interface: the interface can ask for an upgrade of a file, not for a signature over bytes of its choosing.

The protection is what the system gives. On **Linux without a keyring** `safeStorage` still "encrypts", with a key built into Chromium: any program of the user can then read the private half and sign as this viewer. The viewer says so before upgrading. On Windows, DPAPI protects the key from other users of the computer, not from other programs of the same user.

## Electron and Chromium

The application is Electron, which carries Chromium. A release is made with a recent Electron, and **a new Electron version is taken every few months, and at once for a security fix** that reaches the
renderer. The release notes say which Electron a version has (Help › About shows it too).

## Releases

The release files are built from the repository on the maintainer's computer (the `.exe`, `.deb` and `.rpm`, in a container) and, for the `.dmg`, by a GitHub Actions workflow run by hand, and are **not signed yet** (Windows and macOS warn on the first launch). Check a file against the checksums in the release notes.
