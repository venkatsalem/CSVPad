# CSVPad

Fast, keyboard-friendly CSV editor for Windows — inspired by Modern CSV.
Electron + AG Grid + PapaParse.

## Features

- Opens CSV/TSV/delimited files with auto-detected delimiter, encoding (BOM + jschardet), and line endings — all preserved on save
- Editable grid with undo/redo (Ctrl+Z / Ctrl+Y), header-row toggle, spreadsheet-style column letters
- Row/column operations via right-click menu: insert, delete, duplicate, move, sort A→Z / Z→A, rename column
- Find & replace (Ctrl+F / Ctrl+H) with match-case option
- Recent files, drag-and-drop to open, unsaved-changes guard, OS dark/light theme

## Shortcuts

| Key | Action |
|---|---|
| Ctrl+N / Ctrl+O | New / Open |
| Ctrl+S / Ctrl+Shift+S | Save / Save As |
| Ctrl+F / Ctrl+H | Find / Find & replace |
| Ctrl+C / Ctrl+X | Copy / cut cell (rows when multi-selected via Ctrl/Shift+click) |
| Ctrl+V | Paste — multi-cell blocks expand the grid Excel-style |
| Ctrl+D | Duplicate row |
| Alt+↑ / Alt+↓ | Move row up / down |
| Delete | Clear cell |
| Ctrl+Z / Ctrl+Y | Undo / redo cell edits |
| F12 | DevTools |

## Develop

```
npm install
npm start
```

## Build

```
npm run package   # electron-packager → dist/CSVPad-win32-x64/CSVPad.exe (reliable)
npm run build     # electron-builder single-file portable (needs symlink privilege / Developer Mode)
```

No app icon yet — drop a 512×512 `icon.png` in the repo root and generate `build/icon.ico`
(same png-to-ico approach as QueryPad), then add `--icon=build/icon.ico` to the package script.
