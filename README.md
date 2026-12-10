# CSVPad

Fast, keyboard-friendly CSV editor for Windows — inspired by Modern CSV.
Electron + AG Grid + PapaParse.

## Features

- Opens CSV/TSV/delimited files with auto-detected delimiter, encoding (BOM + jschardet), and line endings — all preserved on save
- Editable grid with undo/redo (Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z) for cell edits, paste/cut, clear, row/column insert-delete-move, sort, and rename
- Spreadsheet-style selection: click/drag or Shift+click any cell range, drag row numbers or column headers for multi-row/multi-column selections, Ctrl+A or the top-left corner for the whole table
- Clipboard works on any selection: copy/cut/paste TSV blocks (Excel-compatible), multi-cell pastes expand the grid, and the copied range keeps an Excel-style border until paste/Esc
- Toolbar copy-as CSV / TSV / Markdown buttons export the whole table in one click
- Context menus scoped to what you click: right-click row numbers for row operations, column headers for column operations (insert, delete, duplicate, move, sort, rename), and cells for copy/cut/paste — a right-click never collapses a bulk selection
- Find & replace (Ctrl+F / Ctrl+H) with match-case option
- Recent files, drag-and-drop to open, unsaved-changes guard, OS dark/light theme

## Shortcuts

| Key | Action |
|---|---|
| Ctrl+N / Ctrl+O | New / Open |
| Ctrl+S / Ctrl+Shift+S | Save / Save As |
| Ctrl+F / Ctrl+H | Find / Find & replace |
| Ctrl+A | Select the whole table |
| Click / drag | Select a cell range |
| Shift+click / Shift+Arrows | Extend the selection |
| Click or drag row numbers | Select rows (Shift+click extends) |
| Click or drag column headers | Select columns (Shift+click extends) |
| Top-left corner | Select the whole table |
| Ctrl+C / Ctrl+X | Copy / cut the selection (cell, range, rows or columns) |
| Ctrl+V | Paste — multi-cell blocks expand the grid Excel-style |
| Delete / Backspace | Clear cells — deletes whole rows/columns when a full row/column selection is active |
| Ctrl+D | Duplicate row |
| Alt+↑ / Alt+↓ | Move row up / down |
| Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z | Undo / redo any edit or structural change |
| Esc | Close menus/find or clear the copied-range border |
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
