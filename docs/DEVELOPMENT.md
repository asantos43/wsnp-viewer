# Development

## Prerequisites

- Node.js 22.22.2 or newer (on the 24 line, 24.15.0 or newer) and npm.
- On Linux, to run the Electron app in a container or on a server, a virtual display (`xvfb-run`) and the
  `--no-sandbox` argument (Chromium's sandbox helper cannot be set up there). A normal desktop needs neither.
- To build the release files: Docker (`node scripts/release-local.mjs`, `docs/RELEASING.md`): nothing else is installed. `npm run package:*` on the host itself needs `rpm` (for `.rpm`) and, on Fedora, `libxcrypt-compat` (a library the
  packaging tool needs; without installing it: `dnf download libxcrypt-compat`, unpack the x86_64 rpm with `rpm2cpio | cpio -idm` in a scratch folder and run the packaging with `LD_LIBRARY_PATH=<folder>/usr/lib64`).

```sh
npm ci
```

## Layout

```
electron/     the main process: main.ts (starts the app), window.ts (the frameless window and its session), ui-protocol.ts (serves the
              interface), preload.ts, menu.ts (macOS), snapshot-view.ts (the wsnp:// protocol), prototype-runner.ts (the experiments)
src/          the interface (renderer): React, Tailwind; theme/ (tokens), i18n/, components/, workbench/ (title bar, activity bar, side bar, editor group, status bar)
core/         plain TypeScript with no Electron imports: archive/ (ZIP reader and writer), upgrade/ ("Upgrade…"), serve.ts
vendor/       pagekeep-offline/: PageKeep's behaviour modules, copied by scripts/sync-offline.mjs (never edited here)
export/       image and PDF capture
prototype/    the phase 0 experiments (throwaway): experiments/, validate-min.ts
fixtures/     builders of synthetic .wsnp files and PageKeep ZIPs (build.ts, with pictures and PDFs for the viewers; pdf.ts makes a valid PDF), and of files to refuse or flag (hostile.ts), used by the tests and the experiments
e2e/          end-to-end tests (Playwright driving the Electron app)
docs/         the specification, guidelines, architecture and this guide
tests/        a reference for the WSNP format only; not run
```

## Scripts

| Command | What it does |
| --- | --- |
| `npm run app` | Builds everything and starts the app |
| `npm run build` | `build:ui` (the interface, Vite, into `dist/`) and `build:electron` (the main process and the preload, into `dist-electron/`) |
| `npm run prototype` | Builds and runs every phase 0 experiment |
| `npm test` | Unit and component tests (vitest): `core/`, `electron/`, `export/`, `prototype/`, `src/` |
| `npm run test:e2e` | Builds, then runs the Playwright tests against the real Electron app (each launch has its own `--user-data-dir`). On Linux with mutter (GNOME), the windows open on a virtual screen and do not appear on the desktop; `WSNP_E2E_SHOW=1 npm run test:e2e` shows them |
| `npm run notices` / `npm run notices:check` | Writes `THIRD-PARTY-NOTICES.md` (the licences of the libraries bundled into the application, with their texts, and what Electron ships) / fails when it is out of date; CI runs the check. Run `npm run notices` after changing a dependency that the application imports (the list is `ROOTS` in `scripts/third-party-notices.mjs`). The installers carry the file and the About window shows it |
| `node scripts/sync-offline.mjs <PageKeep clone> [ref]` / `--check [<PageKeep clone>]` | Copies PageKeep's offline behaviour modules into `vendor/pagekeep-offline/`, byte for byte, and records where they came from in `VENDORED.json` / fails when the copies differ from that record (or, with a clone, from its commit). The viewer runs these modules in place of a file's scripts (`core/reader/`): change behaviour there, never in `vendor/` |
| `npm run lint` | oxlint |
| `npm run typecheck` | `tsc` with no output |
| `npm run package:smoke` | Opens what `release/` holds with the tool of the system (`dpkg-deb`, `rpm`) and checks the menu entry, the `.wsnp` file type (by name and by the first entry of the ZIP), the icon and the install script; starts the unpacked application with `--app-version` and compares the version, and on Linux runs the upgrade tests (`e2e/upgrade.spec.ts`) on that packaged application. Run after the packages are built |
| `npm run package:linux` / `package:win` / `package:mac` | Builds the release files into `release/` (unsigned) |
| `node scripts/release-local.mjs [--targets=linux,win] [--publish]` | The checks, then the release files built **in a container** (only Docker is needed), their smoke test and `SHA256SUMS.txt`; with `--publish`, the GitHub release (`docs/RELEASING.md`) |

## PageKeep's behaviour modules

"Upgrade…" writes `vendor/pagekeep-offline/` into snapshots. It is a copy of `page-snapshot-extension/lib/offline/` of [PageKeep](https://github.com/asantos43/webpage-snapshot), with its licence (MPL-2.0, the same as this
project's). `VENDORED.json` records the commit, the ref, the version and the SHA-256 of every file, and a test fails when a file is not what it records.

```sh
git -C <PageKeep clone> fetch
node scripts/sync-offline.mjs <PageKeep clone> origin/main   # copy from a ref (what is committed, not the working tree)
node scripts/sync-offline.mjs --check <PageKeep clone>       # the copy is what that commit holds
npm run notices                                              # the notices name the version and the commit
```

Never edit these files or format them: they are written into pages through `Function.prototype.toString()`. After a sync run `npm test` and `npm run test:e2e`. PageKeep's version number decides what is
refused as "written by a newer PageKeep", so vendor a commit whose version is not lower than the last one.

The upgrade tests run against the packaged application too (`WSNP_E2E_APP=release/linux-unpacked/wsnp-viewer npx playwright test e2e/upgrade.spec.ts`), which `npm run package:smoke` does on Linux.

## Running the experiments

```sh
npm run prototype -- --experiments=isolation,large,capture,pdf,convert,metrics,iframe
```

| Option | Meaning |
| --- | --- |
| `--experiments=a,b` | Only these; without a value, all of them |
| `--big-mb=N` | Size of the big test file, in MiB (default 256; the plan's test is 1024). The file is written once to `.cache/`, which is not committed. |
| `--real-zip=FILE` | Also convert a real PageKeep ZIP (or set `WSNP_REAL_ZIP`). It stays local: only aggregate numbers are printed. |
| `--timeout=SECONDS` | Longest an experiment may run (default 180) |
| `--out=FILE` | Where to write the JSON results (default `prototype/results/`) |

`WSNP_PRINT_TO=FILE` (for the end-to-end tests only) makes **Print** write a PDF of what would be printed to `FILE` instead of opening the system's print dialog, which a test cannot answer.

`WSNP_OPEN_WITH_LOG=FILE` (end-to-end tests only) makes **Open With…** append the path of the copy it would have handed over to `FILE`, instead of asking the system for an application.

`WSNP_DEBUG=1` prints progress lines to stderr. Experiments stop the run with exit code 3 if the app's memory
goes over 4 GB, so a mistake cannot take the computer with it.

The `iframe` experiment (phase 1 spike) shows a window for a few seconds: a hidden window does not paint and a click reaches an iframe only on screen.

The other experiments render in hidden windows. A hidden window that is not rendered offscreen never paints, so
anything that photographs a page must use `offscreen: true` (see `SnapshotViewOptions`).

## Tests

- **Unit** tests are `*.test.ts` next to the code and use synthetic files from `fixtures/`. **Component** tests are `*.test.tsx` with `// @vitest-environment happy-dom` on the first line.
- **End-to-end** tests start the app with `--serve` and ask it to run each experiment; every check of every
  experiment must pass.
- Hostile inputs (ZIP64, encryption, unsafe names, wrong sizes) are covered in `core/archive/reader.test.ts`.
