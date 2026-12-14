<p align="center"><img src="assets/readme-icon.png" width="128" alt="MediaLibrary"></p>

# MediaLibrary

English | [简体中文](./README.zh-CN.md)

MediaLibrary is a local Windows application for organizing and browsing photos, RAW files and videos. It keeps media in ordinary folders, with a catalog for albums, favorites, tags and related versions. The interface is in Simplified Chinese.

Choose a permanent library from the home screen, then choose a source folder for each import. Review the proposed groups and destinations before copying. Imports verify the copied data and retain the source files.

- Browse a timeline or events, open large previews and play videos. Generate a local compatible video preview when the built-in player cannot decode the original video.
- Keep RAW/JPEG pairs, Live Photos, edited versions and recognized video companions together. Choose the displayed version or adjust associations.
- Search by filename, event, tags, date, camera and format. Albums can reference the same media without making additional copies.
- Skip exact duplicates on import. Review library duplicates before moving them to the recoverable trash area.
- Preview migration of an existing library, resume interrupted work, undo recorded operations and back up catalog information.

## Folder layout

```text
Library/
├── 2026-06-12~06-15_Trip/
│   ├── 20260612_093015_Camera_001.jpg
│   └── 20260612_093015_Camera_001.raf
├── 2026-06_日常/
├── Screenshots/2026-06/
└── Downloads/2026-06/
```

Events occupy one folder; everyday media is grouped by month. The sequence increases when filenames collide. The application does not change the capture timestamps embedded in the originals.

## Install and use

Windows 11 x64 is the supported target. The installer includes Electron, the .NET runtime and media tools.

[Download the Windows installer](https://github.com/icelemon233/MediaLibrary/releases/latest) and run the x64 setup file. The installer is unsigned. A current-user installation and everyday use run with standard permissions.

On the home screen, swipe or use the arrows to turn the recent photos. Click a print to open it or the star to save a favorite. Keyboard users can press Home and End in the gallery to jump across large collections.

1. Choose **选择图库** on the home screen. Use **扫描图库** to index existing media.
2. Choose **导入照片** for new material, or **整理 → 迁移预览** to reorganize existing content.
3. Adjust event names, dates and groups. For an existing event, select **并入已有事件**. Directory changes appear in the preview.
4. Generate the preview, inspect the destinations and confirm the operation.

Uncertain dates, unmatched companions and unsupported attachments remain pending. A partly duplicated association can be detached and organized separately, then linked again in the library. Originals remain in their source folders after import. RAW viewing uses embedded previews; this application does not develop RAW images or edit original pixels.

The hidden `.medialibrary` directory stores catalog data, plans, recovery records and trash. Keep it with the media when moving a library. Exported catalog backups contain metadata and relationships, not copies of the photos and videos. The preview cache is separate and can be regenerated.

See [development and verification](docs/DEVELOPMENT.md) for build commands and test boundaries. MediaLibrary is maintained as part of the Cinna application series; developer metadata uses **Cinna**.
