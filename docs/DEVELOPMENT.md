# Development

MediaLibrary targets Windows 11 x64. The renderer uses strict TypeScript, React and the vendored public Cinna Design package. Electron owns the sandboxed window, dialogs, tray and resource streaming. A separate .NET 10 worker owns the application service, metadata scanner, catalog and operation engine.

## Build

Use the SDK selected by `global.json`, pnpm from `package.json`, and the dependency lockfiles.

```powershell
pwsh -File scripts/build.ps1
pwsh -File scripts/package.ps1 -PackageOnly
```

`pnpm build` builds the renderer. `pnpm build:app` runs the checks, builds the worker and native window frame, then creates and verifies a complete Electron payload. `pnpm package` creates an Inno candidate. `-PayloadOnly` produces a private staging payload. `-SkipChecks` skips repeated behavior tests while rebuilding all application sources.

The app uses local copies of the approved CinnaAssets 05 and 08 exports. `pnpm assets` checks the per-size hashes in `scripts/icon-set.json` and produces the title, tray and README files. The separate artwork archive is not needed for normal builds. The installer validates its exported day and night backgrounds. Re-exporting those scenes requires the private masters.

`pnpm dev` starts Vite, the actual Electron window and its worker. `pnpm dev:renderer` starts the webpage alone. The unpackaged host accepts a loopback root URL through `CINNA_DEV_SERVER_URL`. Production loads the bundled assets. `pnpm desktop` opens the built production renderer in the development host.

`prepare-tools.ps1` verifies the pinned ExifTool package and FFmpeg executable. ExifTool is obtained from the official download page; a pinned Gyan FFmpeg 9.0 full-build executable can be supplied with `-FfmpegPath`. Tool versions and SHA-256 values are recorded under `.deps`. Installer compilation uses Inno Setup 7.1.0 and the existing Cinna native scene UI. See [the local adapter](../installer/inno/MEDIALIBRARY-ADAPTER.md).

## Data boundaries

- Original media stays in a configured library. Imports copy from an explicitly selected source; existing-event extensions can move existing files inside the library, with all moves listed in the preview.
- Every physical change uses a persisted plan and write-ahead recovery entry. Copy uses a temporary file, content verification and a non-overwriting commit. Same-volume migration uses rename/move. A changed source or occupied destination stops the affected work.
- Stable file and asset IDs preserve albums and preferences through application moves. A rescan can reconcile an externally renamed file when a unique stored content hash identifies it.
- Complete associations are treated together. Ambiguous partial duplicates stay pending rather than silently discarding a RAW file or video companion.
- Duplication is a byte-content decision. Execution rechecks the relevant original and retained file; clearing duplicate trash also requires a valid retained copy.
- Catalog backups use SQLite backup. Restoring metadata does not move media files. Before restoring, the current catalog is backed up and references are validated. Unsupported schema versions are not reinitialized.
- Original capture metadata is read without writing it. Manual date decisions are application data and are reflected in planned filenames. Missing or conflicting evidence is shown separately.
- ExifTool receives UTF-8 arguments through stdin, including Unicode Windows paths. FFmpeg media decoding is restricted to local protocols and media demuxers. No user media is sent to a remote service.
- The media cache is disposable; catalog, relationships, plans, source provenance and trash are user data. Their lifecycles are separate.

## Verification

```powershell
pnpm check
pnpm native
pnpm test:worker
dotnet test tests/MediaLibrary.Tests.csproj
node scripts/fixtures.mjs
node scripts/run-qa.mjs
node scripts/ui-flow.mjs
```

Run the UI scripts against a newly generated fixture only. The renderer smoke scripts connect to the actual Electron window through its local QA debugging port. They use generated JPEG/video fixtures under `.runtime`. `make-video-fixture.ps1` and `video-flow.mjs` exercise H.264 MP4, HEVC MP4 and H.264 MOV, including the compatible-preview route. `test:worker` verifies the real separate process, import preview, confirmed execution, backups, resource identities, photo decoding, video ranges, cancellation and restart.

`tools/MediaLibrary.Audit` only reads a media tree and writes its catalog, previews and report to a separate directory. Its argument validation forbids putting the report directory inside the inspected library. It can reuse an existing audit index with `--from-index` for decoding and association regression checks.

Installer QA uses private registration IDs, installation directories, shortcuts and application data. `test.ps1` verifies installation, upgrades, shortcut choices, path guards and uninstall preservation. `test-custom.ps1` verifies the real native presentation, settings drawer and cancelled-installation/upgrade recovery. Physical multi-monitor, system-DPI, UAC and audible sound checks have their own verification records.

## Layout and maintenance

- `src/features`: gallery, albums, organizer, trash and settings.
- `native/MediaLibrary.Core`: models, catalog, scanning, planning, durable operations and media decoding.
- `native/MediaLibrary.Native`: separate-process RPC, resource identity checks and worker lifecycle.
- `desktop`: Electron main/preload, native dialogs, window/tray and bounded protocol streaming.
- `tests`: real file and SQLite behavior in isolated directories.
- `assets`: application artwork and derived icons; `installer/inno/assets`: matching day/night scenes.
- `installers`: current user-facing setup executable. `.packaging`: staging, manifests and rollback/verification records.

Migration tests use generated media. A personal-library migration requires the user to confirm the concrete preview in the application. Daily installation follows the active task authorization. Detailed code ownership is recorded in [the project structure](project-structure.md).
