# MediaLibrary installer adaptation

The native scene UI, transaction, rollback and QA harness are vendored from the existing Cinna Windows installer. `upstream-files.json` records the imported file hashes. The shared UI and rollback sources remain unchanged.

Product-specific adaptations are limited to `product.json`, the `media` prerequisite and isolated QA arguments in `build.ps1`, and the `media` normal-exit branch in `setup.iss`. They do not modify the other Cinna applications. Reconcile these adaptations when updating the shared installer sources.

MediaLibrary packages Electron and a self-contained .NET business worker. `--request-exit` signals the running application, which pauses at a recoverable boundary and waits for its owned jobs and media tools. Setup checks the installed main process and `resources/native/MediaLibrary.Native.exe` before changing application files.

Scenes are specific to MediaLibrary, generated with the built-in image generator from the Cinna identity references. Day and night sources are separate from the application icon. `export-scenes.ps1` creates JPEGs and the source/export manifest. `test-assets.ps1` validates identity, hashes, dimensions and theme contrast.

Production output contains the versioned setup executable only. Internal build records and candidates remain under `.packaging`. First daily installation is user initiated; installer QA uses isolated paths and registrations.
