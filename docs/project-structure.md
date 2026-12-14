# Project structure

MediaLibrary is a Windows Electron application with a separate .NET business worker.

```text
src/
  cinna/                    Home layout, physical controls and theme styles
  features/                 Home, gallery, organizer, albums, trash and settings
  shared/                   Typed bridge, Cinna controls and window caption
desktop/
  main.cjs                  Window, dialogs, tray, sessions and lifecycle
  preload.cjs               Bounded renderer capabilities
  native-client.cjs         Correlated worker requests and normal shutdown
  resources.cjs             ID-bound photo/video and bundled-asset streaming
  win32/                    Native Windows frame hit testing
native/
  MediaLibrary.Core/        Catalog, models, scanning and durable operations
  MediaLibrary.Native/      Worker entry, RPC and media identity validation
tests/
  desktop/                  IPC, identity, ownership and range boundaries
  integration/              Real worker and packaged-worker workflows
scripts/                    Development, assets, builds, packaging and QA
installer/inno/             Transactional installer and native presentation
assets/                     Application artwork and exported identity images
```

The renderer calls the public preload interface. Main verifies the sender and frame, handles user-selected native dialogs and forwards allowed business commands. The worker owns SQLite and media operations. Media requests use stable file IDs. Main opens the path returned for that ID and checks its timestamp, length and link boundaries before streaming.

`pnpm build` produces `dist/`. `pnpm build:app` creates a complete payload, and `pnpm package` builds the installer. `node_modules/`, `.deps/`, `.runtime/`, `.packaging/`, native `bin/obj/publish` and generated native modules are ignored. `installers/` contains user-facing setup candidates. Payload, source and verification records are stored under `.packaging/`.

A fresh installation waits for an explicit folder choice. Home groups companion files by asset ID. It displays at most 24 recent covers and excludes the trash. Favorites and filtered event results span the current collection and album.

Saved settings remain in the existing application data root. Electron browser data is scoped to its `Electron/` subdirectory. The catalog remains `.medialibrary/catalog.db` inside the configured library with schema version 1. Media originals, plans, relationships, tags, albums and recovery journals retain their existing identities.

## Maintenance handoff

Maintenance reads the current main-frame editor state through a correlated preload request. Unsaved settings, album names and manual date input block an automatic exit. Tag and group drafts count as recoverable only when the stored value matches the current edit and the active plan snapshot can restore it. Pending saves, native dialogs and IME composition keep the instance busy.

Exit checks this state again and holds further editor input while the worker closes. A cancelled or failed exit releases that hold. An unavailable renderer reports an unknown state and blocks an automatic handoff. The status file contains state flags, with draft contents staying in the renderer and its existing storage.
