'use strict';

/*
 * Document model: state.rows is the single source of truth — an array of
 * string arrays holding EVERY line of the file, including the header line
 * when state.headerRow is true. The grid never owns data: cells read/write
 * state.rows through valueGetter/valueSetter, and rowData is just an array
 * of {__i} pointers into state.rows.
 */

const state = {
  filePath: null,
  fileName: 'untitled.csv',
  rows: [],
  colCount: 0,
  headerRow: true,
  delimiter: ',',
  newline: '\r\n',
  encoding: 'utf-8',
  bom: false,
  trailingNewline: true,
  dirty: false,
  loaded: false,
};

let api = null;
let matches = [];
let matchIdx = -1;

/*
 * Selection is a rectangle over DISPLAYED rows (0-based, header row excluded)
 * and DATA columns. Row selection = full-width rectangle, column selection =
 * full-height rectangle, so copy/paste/clear only need one code path.
 */
const selection = { ar: 0, ac: 0, fr: 0, fc: 0 };
let copyRange = null; // last copied rectangle, highlighted until paste/Esc
let dragMode = null; // 'cell' | 'row' | 'col' while the mouse button is down
let mouseSelecting = false; // a left-button press inside the grid is in progress
const ignoredFocusPositions = new Set(); // focus events caused by our own selection helpers
let paintQueued = false;

const $ = (id) => document.getElementById(id);

/* ---------- helpers ---------- */

function colLetter(i) {
  let s = '';
  i += 1;
  while (i > 0) {
    const m = (i - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
}

function dataOffset() {
  return state.headerRow ? 1 : 0;
}

function isEditing() {
  return api && api.getEditingCells().length > 0;
}

function isTypingTarget(target) {
  if (!target || !target.closest) return false;
  const el = target.closest('input, textarea, [contenteditable="true"]');
  return !!(el && !el.closest('.hidden') && el.offsetParent !== null);
}

function confirmDiscard() {
  return !state.dirty || confirm('Discard unsaved changes?');
}

function setDirty(d) {
  if (state.dirty === d) return;
  state.dirty = d;
  window.csvpad.setDirty(d);
  updateTitle();
  $('st-dirty').classList.toggle('hidden', !d);
}

function updateTitle() {
  document.title = `${state.fileName}${state.dirty ? ' •' : ''} — CSVPad`;
}

function delimName(d) {
  return { ',': 'Comma', ';': 'Semicolon', '\t': 'Tab', '|': 'Pipe' }[d] || JSON.stringify(d);
}

function updateStatus() {
  if (!state.loaded) return;
  const dataRows = Math.max(0, state.rows.length - dataOffset());
  $('st-dims').textContent = `${dataRows.toLocaleString()} rows × ${state.colCount} cols`;
  $('st-delim').textContent = delimName(state.delimiter);
  $('st-enc').textContent = state.encoding.toUpperCase() + (state.bom ? ' BOM' : '');
  $('st-eol').textContent = state.newline === '\r\n' ? 'CRLF' : state.newline === '\r' ? 'CR' : 'LF';
}

let statusTimer = 0;

function flashStatus(msg) {
  const el = $('st-msg');
  el.textContent = msg;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { el.textContent = ''; }, 1800);
}

/* ---------- selection ---------- */

function clampInt(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function displayedCount() {
  return api ? api.getDisplayedRowCount() : 0;
}

function selBounds() {
  return {
    r1: Math.min(selection.ar, selection.fr),
    r2: Math.max(selection.ar, selection.fr),
    c1: Math.min(selection.ac, selection.fc),
    c2: Math.max(selection.ac, selection.fc),
  };
}

function inSelection(row, col) {
  const b = selBounds();
  return row >= b.r1 && row <= b.r2 && col >= b.c1 && col <= b.c2;
}

function clampSelection() {
  const maxR = Math.max(0, displayedCount() - 1);
  const maxC = Math.max(0, state.colCount - 1);
  selection.ar = clampInt(selection.ar, 0, maxR);
  selection.fr = clampInt(selection.fr, 0, maxR);
  selection.ac = clampInt(selection.ac, 0, maxC);
  selection.fc = clampInt(selection.fc, 0, maxC);
}

function resetSelection() {
  selection.ar = 0;
  selection.ac = 0;
  selection.fr = 0;
  selection.fc = 0;
}

function ignoreFocusAt(row, colId) {
  ignoredFocusPositions.add(row + '|' + colId);
}

function setSelection(r1, c1, r2, c2, opts = {}) {
  selection.ar = r1;
  selection.ac = c1;
  selection.fr = r2;
  selection.fc = c2;
  clampSelection();
  if (opts.focus) {
    const b = selBounds();
    ignoreFocusAt(b.r1, 'c' + b.c1);
    focusCell(b.r1, b.c1);
  }
  queuePaint();
}

function selectAll() {
  if (!state.loaded || !api || !displayedCount()) return;
  setSelection(0, 0, displayedCount() - 1, Math.max(0, state.colCount - 1));
  if (!api.getFocusedCell()) {
    const b = selBounds();
    ignoreFocusAt(b.r1, 'c' + b.c1);
    focusCell(b.r1, b.c1);
  }
}

function selectRowAt(display, extend) {
  if (!state.loaded) return;
  const maxC = Math.max(0, state.colCount - 1);
  if (extend) {
    selection.fr = display;
    selection.ac = 0;
    selection.fc = maxC;
  } else {
    selection.ar = display;
    selection.ac = 0;
    selection.fr = display;
    selection.fc = maxC;
  }
  clampSelection();
  queuePaint();
}

function selectColumnAt(col, extend) {
  if (!state.loaded) return;
  const maxR = Math.max(0, displayedCount() - 1);
  if (extend) {
    selection.fc = col;
    selection.ar = 0;
    selection.fr = maxR;
  } else {
    selection.ac = col;
    selection.fc = col;
    selection.ar = 0;
    selection.fr = maxR;
  }
  clampSelection();
  queuePaint();
}

function extendSelectionBy(dr, dc) {
  if (!state.loaded || !api) return;
  const maxR = Math.max(0, displayedCount() - 1);
  const maxC = Math.max(0, state.colCount - 1);
  selection.fr = clampInt(selection.fr + dr, 0, maxR);
  selection.fc = clampInt(selection.fc + dc, 0, maxC);
  ignoreFocusAt(selection.fr, 'c' + selection.fc);
  api.ensureIndexVisible(selection.fr);
  api.ensureColumnVisible('c' + selection.fc);
  api.setFocusedCell(selection.fr, 'c' + selection.fc);
  queuePaint();
}

function updateSelectionLabel() {
  const el = $('st-pos');
  if (!state.loaded || !displayedCount()) {
    el.textContent = '';
    return;
  }
  const b = selBounds();
  const rows = b.r2 - b.r1 + 1;
  const cols = b.c2 - b.c1 + 1;
  const start = `${colLetter(b.c1)}${b.r1 + 1}`;
  if (rows === 1 && cols === 1) {
    el.textContent = start;
    return;
  }
  el.textContent = `${start}:${colLetter(b.c2)}${b.r2 + 1} · ${rows}×${cols}`;
}

/*
 * Highlighting is painted directly on the rendered cells rather than through
 * ag-grid's cellClass, because Community has no range model and force-refreshing
 * cells would throw away the focused cell. Rendered cells are recycled while
 * scrolling, so the viewport/model events repaint the visible window.
 */
function paintSelection() {
  paintQueued = false;
  const grid = $('grid');
  if (!grid) return;
  grid.querySelectorAll('.cp-sel, .cp-sel-row, .cp-col-sel, .cp-copy').forEach((el) => {
    el.classList.remove(
      'cp-sel', 'cp-sel-row', 'cp-col-sel', 'cp-copy',
      'cp-copy-t', 'cp-copy-r', 'cp-copy-b', 'cp-copy-l',
    );
  });
  updateSelectionLabel();
  if (!state.loaded || !displayedCount()) return;
  const b = selBounds();
  const cr = copyRange;
  grid.querySelectorAll('.ag-row[row-index]').forEach((rowEl) => {
    const r = parseInt(rowEl.getAttribute('row-index'), 10);
    const inSelRow = r >= b.r1 && r <= b.r2;
    const inCopyRow = !!cr && r >= cr.r1 && r <= cr.r2;
    if (!inSelRow && !inCopyRow) return;
    rowEl.querySelectorAll('.ag-cell[col-id]').forEach((cellEl) => {
      const colId = cellEl.getAttribute('col-id');
      if (colId === '#') {
        if (inSelRow) cellEl.classList.add('cp-sel-row');
        return;
      }
      if (!colId || colId[0] !== 'c') return;
      const c = parseInt(colId.slice(1), 10);
      if (inSelRow && c >= b.c1 && c <= b.c2) cellEl.classList.add('cp-sel');
      if (inCopyRow && c >= cr.c1 && c <= cr.c2) {
        let edge = false;
        if (r === cr.r1) { cellEl.classList.add('cp-copy-t'); edge = true; }
        if (r === cr.r2) { cellEl.classList.add('cp-copy-b'); edge = true; }
        if (c === cr.c1) { cellEl.classList.add('cp-copy-l'); edge = true; }
        if (c === cr.c2) { cellEl.classList.add('cp-copy-r'); edge = true; }
        if (edge) cellEl.classList.add('cp-copy');
      }
    });
  });
  grid.querySelectorAll('.ag-header-cell[col-id]').forEach((headEl) => {
    const colId = headEl.getAttribute('col-id');
    if (!colId || colId[0] !== 'c') return;
    const c = parseInt(colId.slice(1), 10);
    if (c >= b.c1 && c <= b.c2) headEl.classList.add('cp-col-sel');
  });
}

function queuePaint() {
  if (document.hidden) {
    paintSelection();
    return;
  }
  if (paintQueued) return;
  paintQueued = true;
  requestAnimationFrame(paintSelection);
}

/* ---------- undo / redo ---------- */

const HISTORY_LIMIT = 200;
const history = { entries: [], index: -1, applying: false };

function pushHistory(entry) {
  if (history.applying) return;
  history.entries.length = history.index + 1;
  history.entries.push(entry);
  if (history.entries.length > HISTORY_LIMIT) history.entries.shift();
  history.index = history.entries.length - 1;
}

function clearHistory() {
  history.entries.length = 0;
  history.index = -1;
}

function applyHistory(dir) {
  const target = dir < 0 ? history.index : history.index + 1;
  if (target < 0 || target >= history.entries.length) return false;
  history.applying = true;
  try {
    const entry = history.entries[target];
    if (dir < 0) entry.undo();
    else entry.redo();
    history.index = target + dir;
    setDirty(true);
  } finally {
    history.applying = false;
  }
  updateStatus();
  queuePaint();
  flashStatus(dir < 0 ? 'Undo' : 'Redo');
  return true;
}

function undo() {
  return applyHistory(-1);
}

function redo() {
  return applyHistory(1);
}

function snapshotRows(idxs) {
  const snap = new Map();
  for (const i of idxs) snap.set(i, [...(state.rows[i] || [])]);
  return snap;
}

function restoreRows(snap) {
  for (const [i, row] of snap) state.rows[i] = [...row];
}

function refreshRowsByIdx(idxs) {
  if (!api) return;
  const off = dataOffset();
  const nodes = [];
  for (const sr of idxs) {
    const node = api.getDisplayedRowAtIndex(sr - off);
    if (node) nodes.push(node);
  }
  if (nodes.length) api.refreshCells({ rowNodes: nodes });
  queuePaint();
}

function rowSnapshotsEntry(before, after) {
  const idxs = [...before.keys()];
  return {
    undo() {
      restoreRows(before);
      refreshRowsByIdx(idxs);
    },
    redo() {
      restoreRows(after);
      refreshRowsByIdx(idxs);
    },
  };
}

function cellChangesEntry(changes) {
  const idxs = [...new Set(changes.map((c) => c.stateRow))];
  return {
    undo() {
      for (const c of changes) {
        const row = state.rows[c.stateRow];
        if (row) row[c.col] = c.before;
      }
      refreshRowsByIdx(idxs);
    },
    redo() {
      for (const c of changes) {
        const row = state.rows[c.stateRow];
        if (row) row[c.col] = c.after;
      }
      refreshRowsByIdx(idxs);
    },
  };
}

/* ---------- grid ---------- */

function buildColumnDefs() {
  const defs = [
    {
      colId: '#',
      headerName: '',
      width: 58,
      pinned: 'left',
      editable: false,
      resizable: false,
      suppressMovable: true,
      lockPosition: true,
      valueGetter: (p) => p.node.rowIndex + 1,
      cellClass: 'cp-rownum',
    },
  ];
  for (let i = 0; i < state.colCount; i++) {
    const letter = colLetter(i);
    const name = state.headerRow ? String(state.rows[0]?.[i] ?? '') || letter : letter;
    defs.push({
      colId: 'c' + i,
      headerName: name,
      headerTooltip: `${letter} (column ${i + 1})`,
      editable: true,
      valueGetter: (p) => {
        const v = state.rows[p.data.__i]?.[i];
        return v == null ? '' : v;
      },
      valueSetter: (p) => {
        const row = state.rows[p.data.__i];
        if (!row) return false;
        const v = p.newValue == null ? '' : String(p.newValue);
        if ((row[i] ?? '') === v) return false;
        row[i] = v;
        setDirty(true);
        return true;
      },
    });
  }
  return defs;
}

function buildRowData() {
  const off = dataOffset();
  const out = new Array(Math.max(0, state.rows.length - off));
  for (let k = 0; k < out.length; k++) out[k] = { __i: k + off };
  return out;
}

function refreshGrid() {
  api.setGridOption('columnDefs', buildColumnDefs());
  api.setGridOption('rowData', buildRowData());
  clampSelection();
  updateStatus();
  queuePaint();
}

function initGrid() {
  api = agGrid.createGrid($('grid'), {
    columnDefs: [],
    rowData: [],
    defaultColDef: { resizable: true, sortable: false, minWidth: 70, width: 150 },
    stopEditingWhenCellsLoseFocus: true,
    suppressMovableColumns: true,
    preventDefaultOnContextMenu: true,
    headerHeight: 30,
    rowHeight: 28,
    onCellFocused: (p) => {
      const colKey = p.column && (p.column.getColId ? p.column.getColId() : p.column);
      if (p.rowIndex != null && ignoredFocusPositions.delete(p.rowIndex + '|' + colKey)) return;
      if (!p.column || p.rowIndex == null || colKey === '#') return;
      // ag-grid focuses a cell on mousedown *before* firing onCellMouseDown, so
      // while a click/drag is in progress the mouse handler owns the selection.
      if (mouseSelecting || isEditing()) return;
      if (typeof colKey !== 'string' || colKey[0] !== 'c') return;
      const c = parseInt(colKey.slice(1), 10);
      setSelection(p.rowIndex, c, p.rowIndex, c);
    },
    onCellValueChanged: (p) => {
      const colId = p.column.getColId();
      if (!colId || colId[0] !== 'c') return;
      const stateRow = p.node.data.__i;
      const col = parseInt(colId.slice(1), 10);
      const before = p.oldValue == null ? '' : String(p.oldValue);
      const after = p.newValue == null ? '' : String(p.newValue);
      if (before === after) return;
      pushHistory(cellChangesEntry([{ stateRow, col, before, after }]));
    },
    onCellMouseDown: (p) => {
      if (!state.loaded || p.rowIndex == null) return;
      const ev = p.event;
      if (!ev || ev.button !== 0) return;
      const colId = p.column.getColId();
      ignoreFocusAt(p.rowIndex, colId);
      if (colId === '#') {
        dragMode = 'row';
        selectRowAt(p.rowIndex, !!ev.shiftKey);
      } else if (colId[0] === 'c') {
        const c = parseInt(colId.slice(1), 10);
        dragMode = 'cell';
        if (ev.shiftKey) {
          selection.fr = p.rowIndex;
          selection.fc = c;
          clampSelection();
          queuePaint();
        } else {
          setSelection(p.rowIndex, c, p.rowIndex, c);
        }
      }
    },
    onCellMouseOver: (p) => {
      if (!dragMode || p.rowIndex == null) return;
      if (dragMode === 'row') {
        if (p.rowIndex === selection.fr) return;
        selection.fr = p.rowIndex;
        clampSelection();
        queuePaint();
        return;
      }
      const colId = p.column.getColId();
      if (!colId || colId[0] !== 'c') return;
      const c = parseInt(colId.slice(1), 10);
      if (p.rowIndex === selection.fr && c === selection.fc) return;
      selection.fr = p.rowIndex;
      selection.fc = c;
      clampSelection();
      queuePaint();
    },
    onViewportChanged: () => queuePaint(),
    onModelUpdated: () => queuePaint(),
    onCellContextMenu: (p) => {
      if (!state.loaded || p.rowIndex == null) return;
      const colId = p.column.getColId();
      const c = colId === '#' ? -1 : parseInt(colId.slice(1), 10);
      const b = selBounds();
      const multiCell = (b.r2 - b.r1 + 1) * (b.c2 - b.c1 + 1) > 1;
      const rowSelection = b.c1 === 0 && b.c2 >= state.colCount - 1;
      const inside = c >= 0
        ? inSelection(p.rowIndex, c)
        : rowSelection && p.rowIndex >= b.r1 && p.rowIndex <= b.r2;
      // Keep a bulk selection intact while opening the menu for bulk actions.
      if (!inside && (c < 0 || !multiCell)) {
        if (c >= 0) setSelection(p.rowIndex, c, p.rowIndex, c);
        else selectRowAt(p.rowIndex, false);
      }
      if (c >= 0) {
        ignoreFocusAt(p.rowIndex, colId);
        api.setFocusedCell(p.rowIndex, colId);
      }
      showContextMenu(p.event, p.node.data.__i, c, c < 0 ? 'row' : 'cell');
    },
  });
}

/* ---------- document ops ---------- */

function newDoc() {
  state.rows = Array.from({ length: 10 }, () => new Array(5).fill(''));
  state.colCount = 5;
  state.headerRow = false;
  state.delimiter = ',';
  state.newline = '\r\n';
  state.encoding = 'utf-8';
  state.bom = false;
  state.trailingNewline = true;
  state.filePath = null;
  state.fileName = 'untitled.csv';
  state.loaded = true;
  $('chk-header').checked = false;
  resetSelection();
  copyRange = null;
  clearHistory();
  setDirty(false);
  hideWelcome();
  refreshGrid();
  updateTitle();
}

function applyPayload(payload) {
  if (!payload) return;
  if (payload.error) {
    alert(payload.error);
    return;
  }
  const res = Papa.parse(payload.text, { header: false, dynamicTyping: false, skipEmptyLines: false });
  let rows = res.data;
  let trailing = false;
  if (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') {
    rows.pop();
    trailing = true;
  }
  if (!rows.length) rows = [new Array(3).fill('')];
  state.rows = rows;
  state.colCount = rows.reduce((m, r) => Math.max(m, r.length), 0) || 1;
  state.delimiter = res.meta.delimiter || ',';
  state.newline = payload.newline;
  state.encoding = payload.encoding;
  state.bom = payload.bom;
  state.trailingNewline = trailing;
  state.filePath = payload.path;
  state.fileName = payload.name;
  state.headerRow = true;
  state.loaded = true;
  $('chk-header').checked = true;
  resetSelection();
  copyRange = null;
  clearHistory();
  setDirty(false);
  hideWelcome();
  refreshGrid();
  updateTitle();
}

async function openFilePath(p) {
  applyPayload(await window.csvpad.openPath(p));
}

async function doOpen() {
  if (!confirmDiscard()) return;
  applyPayload(await window.csvpad.openDialog());
}

function buildCsvText() {
  const out = state.rows.map((r) => r.map((c) => (c == null ? '' : String(c))));
  let text = Papa.unparse(out, { delimiter: state.delimiter, newline: state.newline });
  if (state.trailingNewline) text += state.newline;
  return text;
}

async function saveFile(saveAs) {
  if (!state.loaded) return false;
  const text = buildCsvText();
  let r;
  if (saveAs || !state.filePath) {
    r = await window.csvpad.saveAs({
      suggestedName: state.fileName,
      text,
      encoding: state.encoding,
      bom: state.bom,
    });
    if (!r) return false;
  } else {
    r = await window.csvpad.save({
      filePath: state.filePath,
      text,
      encoding: state.encoding,
      bom: state.bom,
    });
  }
  if (r.error) {
    alert('Save failed: ' + r.error);
    return false;
  }
  if (r.path) {
    state.filePath = r.path;
    if (r.name) state.fileName = r.name;
  }
  setDirty(false);
  updateTitle();
  return true;
}

/* ---------- row / column ops (indices are into state.rows) ---------- */

function focusedCell() {
  const fc = api.getFocusedCell();
  if (!fc || fc.column.getColId() === '#') return null;
  const node = api.getDisplayedRowAtIndex(fc.rowIndex);
  if (!node) return null;
  return { display: fc.rowIndex, stateRow: node.data.__i, col: parseInt(fc.column.getColId().slice(1), 10) };
}

function focusCell(display, col) {
  const colId = 'c' + Math.max(0, Math.min(col, state.colCount - 1));
  const d = Math.max(0, Math.min(display, state.rows.length - dataOffset() - 1));
  api.ensureIndexVisible(d);
  api.ensureColumnVisible(colId);
  api.setFocusedCell(d, colId);
}

function insertRow(at) {
  const row = new Array(state.colCount).fill('');
  state.rows.splice(at, 0, row);
  setDirty(true);
  refreshGrid();
  pushHistory({
    undo() {
      state.rows.splice(at, 1);
      refreshGrid();
    },
    redo() {
      state.rows.splice(at, 0, [...row]);
      refreshGrid();
    },
  });
}

function selectedStateRows() {
  const b = selBounds();
  const out = [];
  for (let r = b.r1; r <= b.r2; r++) {
    const node = api.getDisplayedRowAtIndex(r);
    if (node) out.push(node.data.__i);
  }
  return out;
}

function deleteRows(stateIdxs) {
  if (!stateIdxs.length) return;
  const removed = [...new Set(stateIdxs)]
    .sort((a, b) => a - b)
    .map((index) => ({ index, row: [...(state.rows[index] || [])] }));
  [...removed].reverse().forEach(({ index }) => state.rows.splice(index, 1));
  setDirty(true);
  refreshGrid();
  pushHistory({
    undo() {
      removed.forEach(({ index, row }) => state.rows.splice(index, 0, [...row]));
      refreshGrid();
    },
    redo() {
      [...removed].reverse().forEach(({ index }) => state.rows.splice(index, 1));
      refreshGrid();
    },
  });
}

function duplicateRow(stateIdx) {
  const copy = [...(state.rows[stateIdx] || [])];
  state.rows.splice(stateIdx + 1, 0, copy);
  setDirty(true);
  refreshGrid();
  pushHistory({
    undo() {
      state.rows.splice(stateIdx + 1, 1);
      refreshGrid();
    },
    redo() {
      state.rows.splice(stateIdx + 1, 0, [...copy]);
      refreshGrid();
    },
  });
}

function moveRow(stateIdx, dir) {
  const off = dataOffset();
  const target = stateIdx + dir;
  if (target < off || target >= state.rows.length) return false;
  const tmp = state.rows[stateIdx];
  state.rows[stateIdx] = state.rows[target];
  state.rows[target] = tmp;
  setDirty(true);
  refreshGrid();
  pushHistory({
    undo() {
      const swap = state.rows[stateIdx];
      state.rows[stateIdx] = state.rows[target];
      state.rows[target] = swap;
      refreshGrid();
    },
    redo() {
      const swap = state.rows[stateIdx];
      state.rows[stateIdx] = state.rows[target];
      state.rows[target] = swap;
      refreshGrid();
    },
  });
  return true;
}

function insertCol(at) {
  const positions = state.rows.map((r) => Math.min(at, r.length));
  state.rows.forEach((r, i) => r.splice(positions[i], 0, ''));
  state.colCount++;
  setDirty(true);
  refreshGrid();
  pushHistory({
    undo() {
      state.rows.forEach((r, i) => r.splice(positions[i], 1));
      state.colCount--;
      refreshGrid();
    },
    redo() {
      state.rows.forEach((r, i) => r.splice(positions[i], 0, ''));
      state.colCount++;
      refreshGrid();
    },
  });
}

function deleteCol(i) {
  if (state.colCount <= 1) return;
  const removed = state.rows.map((r) => (i < r.length ? r.splice(i, 1)[0] : null));
  state.colCount--;
  setDirty(true);
  refreshGrid();
  pushHistory({
    undo() {
      state.rows.forEach((r, k) => {
        if (removed[k] != null) r.splice(i, 0, removed[k]);
      });
      state.colCount++;
      refreshGrid();
    },
    redo() {
      state.rows.forEach((r, k) => {
        if (removed[k] != null) r.splice(i, 1);
      });
      state.colCount--;
      refreshGrid();
    },
  });
}

function deleteCols(from, to) {
  const count = to - from + 1;
  if (count <= 0 || count >= state.colCount) return;
  const removed = state.rows.map((r) => r.splice(from, count));
  state.colCount -= count;
  setDirty(true);
  refreshGrid();
  pushHistory({
    undo() {
      state.rows.forEach((r, k) => r.splice(from, 0, ...removed[k]));
      state.colCount += count;
      refreshGrid();
    },
    redo() {
      state.rows.forEach((r) => r.splice(from, count));
      state.colCount -= count;
      refreshGrid();
    },
  });
  const keep = Math.min(from, state.colCount - 1);
  if (displayedCount()) setSelection(0, keep, displayedCount() - 1, keep);
}

/*
 * Delete removes entire rows/columns when a full row/column selection is
 * active (row numbers or column headers clicked), otherwise clears the cells.
 */
function deleteSelection() {
  if (!state.loaded) return;
  const b = selBounds();
  const maxR = displayedCount() - 1;
  const maxC = state.colCount - 1;
  if (maxR < 0) return;
  const fullRows = b.c1 === 0 && b.c2 >= maxC;
  const fullCols = b.r1 === 0 && b.r2 >= maxR;
  if (fullRows && fullCols) {
    clearSelectionCells();
    return;
  }
  if (fullRows) {
    deleteRows(selectedStateRows());
    const keep = Math.min(b.r1, displayedCount() - 1);
    if (keep >= 0) setSelection(keep, 0, keep, maxC);
    return;
  }
  if (fullCols) {
    deleteCols(b.c1, b.c2);
    return;
  }
  clearSelectionCells();
}

function duplicateCol(i) {
  const positions = state.rows.map((r) => Math.min(i + 1, r.length));
  const values = state.rows.map((r) => r[i] ?? '');
  state.rows.forEach((r, k) => r.splice(positions[k], 0, values[k]));
  state.colCount++;
  setDirty(true);
  refreshGrid();
  pushHistory({
    undo() {
      state.rows.forEach((r, k) => r.splice(positions[k], 1));
      state.colCount--;
      refreshGrid();
    },
    redo() {
      state.rows.forEach((r, k) => r.splice(positions[k], 0, values[k]));
      state.colCount++;
      refreshGrid();
    },
  });
}

function moveCol(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= state.colCount) return;
  state.rows.forEach((r) => {
    const a = r[i] ?? '';
    const b = r[j] ?? '';
    r[i] = b;
    r[j] = a;
  });
  setDirty(true);
  refreshGrid();
  pushHistory({
    undo() {
      state.rows.forEach((r) => {
        const a = r[i] ?? '';
        const b = r[j] ?? '';
        r[i] = b;
        r[j] = a;
      });
      refreshGrid();
    },
    redo() {
      state.rows.forEach((r) => {
        const a = r[i] ?? '';
        const b = r[j] ?? '';
        r[i] = b;
        r[j] = a;
      });
      refreshGrid();
    },
  });
}

function sortByCol(i, asc) {
  const off = dataOffset();
  const before = state.rows.slice();
  const body = state.rows.slice(off);
  body.sort((ra, rb) => {
    const a = String(ra[i] ?? '');
    const b = String(rb[i] ?? '');
    const cmp = a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    return asc ? cmp : -cmp;
  });
  state.rows = state.rows.slice(0, off).concat(body);
  const after = state.rows.slice();
  setDirty(true);
  refreshGrid();
  pushHistory({
    undo() {
      state.rows = before;
      refreshGrid();
    },
    redo() {
      state.rows = after;
      refreshGrid();
    },
  });
}

function clearSelectionCells() {
  if (!state.loaded) return;
  const b = selBounds();
  const fullWidth = b.c1 === 0 && b.c2 >= state.colCount - 1;
  const touched = new Set();
  const stateIdxs = [];
  let changed = false;
  const before = new Map();
  for (let r = b.r1; r <= b.r2; r++) {
    const node = api.getDisplayedRowAtIndex(r);
    if (!node) continue;
    stateIdxs.push(node.data.__i);
    before.set(node.data.__i, [...(state.rows[node.data.__i] || [])]);
    const row = state.rows[node.data.__i];
    if (!row) continue;
    if (fullWidth) {
      if (row.some((v) => (v ?? '') !== '')) {
        state.rows[node.data.__i] = new Array(state.colCount).fill('');
        touched.add(node);
        changed = true;
      }
      continue;
    }
    for (let c = b.c1; c <= b.c2; c++) {
      if ((row[c] ?? '') === '') continue;
      row[c] = '';
      touched.add(node);
      changed = true;
    }
  }
  if (!changed) return;
  const after = snapshotRows(stateIdxs);
  setDirty(true);
  api.refreshCells({ rowNodes: [...touched] });
  pushHistory(rowSnapshotsEntry(before, after));
  queuePaint();
}

/* ---------- clipboard ---------- */

function copyRows(stateIdxs) {
  const rows = stateIdxs.map((i) => (state.rows[i] || []).map((c) => (c == null ? '' : String(c))));
  if (!rows.length) return;
  window.csvpad.clipWrite(Papa.unparse(rows, { delimiter: '\t', newline: '\r\n' }));
  const displays = stateIdxs.map((i) => i - dataOffset());
  copyRange = {
    r1: Math.min(...displays),
    r2: Math.max(...displays),
    c1: 0,
    c2: Math.max(0, state.colCount - 1),
  };
  queuePaint();
}

function copySelection(cut) {
  if (!state.loaded || !displayedCount()) return false;
  const b = selBounds();
  const rows = [];
  for (let r = b.r1; r <= b.r2; r++) {
    const node = api.getDisplayedRowAtIndex(r);
    if (!node) continue;
    const row = state.rows[node.data.__i] || [];
    const out = [];
    for (let c = b.c1; c <= b.c2; c++) out.push(row[c] == null ? '' : String(row[c]));
    rows.push(out);
  }
  if (!rows.length) return false;
  window.csvpad.clipWrite(Papa.unparse(rows, { delimiter: '\t', newline: '\r\n' }));
  copyRange = { ...b };
  queuePaint();
  if (cut) clearSelectionCells();
  return true;
}

function tableMatrix() {
  return state.rows.map((r) => {
    const row = [];
    for (let c = 0; c < state.colCount; c++) row.push(r[c] == null ? '' : String(r[c]));
    return row;
  });
}

function copyWholeTable(format) {
  if (!state.loaded) return;
  const rows = tableMatrix();
  let text;
  if (format === 'csv') {
    text = Papa.unparse(rows, { delimiter: ',', newline: '\r\n' });
  } else if (format === 'tsv') {
    text = Papa.unparse(rows, { delimiter: '\t', newline: '\r\n' });
  } else {
    const esc = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
    const header = state.headerRow && rows.length
      ? rows[0]
      : Array.from({ length: state.colCount }, (_, c) => colLetter(c));
    const body = state.headerRow ? rows.slice(1) : rows;
    const head = `| ${header.map(esc).join(' | ')} |`;
    const sep = `| ${header.map(() => '---').join(' | ')} |`;
    const lines = body.map((r) => `| ${r.map(esc).join(' | ')} |`);
    text = [head, sep, ...lines].join('\n');
  }
  window.csvpad.clipWrite(text);
  flashStatus(`Copied as ${format.toUpperCase()}`);
}

function applyPasteBlock(startState, startCol, block) {
  const blockW = Math.max(1, ...block.map((r) => r.length));
  const needRows = startState + block.length - state.rows.length;
  for (let i = 0; i < needRows; i++) {
    state.rows.push(new Array(state.colCount).fill(''));
  }
  if (state.colCount < startCol + blockW) {
    state.colCount = startCol + blockW;
    state.rows.forEach((row) => {
      while (row.length < state.colCount) row.push('');
    });
  }
  block.forEach((brow, ri) => {
    const row = state.rows[startState + ri];
    for (let ci = 0; ci < brow.length; ci++) {
      row[startCol + ci] = brow[ci] == null ? '' : String(brow[ci]);
    }
  });
}

async function pasteClipboard() {
  if (!state.loaded) return;
  const text = await window.csvpad.clipRead();
  if (!text) return;
  const block = Papa.parse(text.replace(/(\r\n|\r|\n)$/, ''), { header: false, dynamicTyping: false }).data;
  if (!block.length) return;

  const b = selBounds();
  const startDisplay = b.r1;
  const startCol = b.c1;
  const node = api.getDisplayedRowAtIndex(startDisplay);
  if (!node) return;
  const startState = node.data.__i;
  const blockW = Math.max(1, ...block.map((r) => r.length));
  const structural = startState + block.length > state.rows.length || startCol + blockW > state.colCount;

  let before;
  let beforeCols = state.colCount;
  let touchedIdxs = [];
  if (structural) {
    before = state.rows.map((row) => [...row]);
  } else {
    touchedIdxs = Array.from({ length: block.length }, (_, i) => startState + i);
    before = snapshotRows(touchedIdxs);
  }

  applyPasteBlock(startState, startCol, block);
  setDirty(true);
  if (structural) refreshGrid();
  else api.refreshCells({ rowNodes: api.getRenderedNodes() });

  if (structural) {
    const after = state.rows.map((row) => [...row]);
    const afterCols = state.colCount;
    pushHistory({
      undo() {
        state.rows = before.map((row) => [...row]);
        state.colCount = beforeCols;
        refreshGrid();
      },
      redo() {
        state.rows = after.map((row) => [...row]);
        state.colCount = afterCols;
        refreshGrid();
      },
    });
  } else {
    const after = snapshotRows(touchedIdxs);
    pushHistory(rowSnapshotsEntry(before, after));
  }

  const maxR = Math.max(0, displayedCount() - 1);
  const maxC = Math.max(0, state.colCount - 1);
  copyRange = null;
  setSelection(
    startDisplay,
    startCol,
    Math.min(maxR, startDisplay + block.length - 1),
    Math.min(maxC, startCol + blockW - 1),
    { focus: true },
  );
}

/* ---------- rename column modal ---------- */

let renameColIdx = -1;

function openRenameModal(i) {
  renameColIdx = i;
  $('rename-input').value = String(state.rows[0]?.[i] ?? '');
  $('modal-backdrop').classList.remove('hidden');
  $('rename-input').focus();
  $('rename-input').select();
}

function closeModal() {
  $('modal-backdrop').classList.add('hidden');
  renameColIdx = -1;
}

function confirmRename() {
  const i = renameColIdx;
  if (i < 0 || !state.headerRow) return closeModal();
  const row = state.rows[0];
  while (row.length <= i) row.push('');
  const before = String(row[i] ?? '');
  const after = $('rename-input').value;
  row[i] = after;
  setDirty(true);
  closeModal();
  refreshGrid();
  if (before === after) return;
  pushHistory({
    undo() {
      if (state.rows[0]) state.rows[0][i] = before;
      refreshGrid();
    },
    redo() {
      if (state.rows[0]) state.rows[0][i] = after;
      refreshGrid();
    },
  });
}

/* ---------- context menu ---------- */

function hideContextMenu() {
  $('ctx-menu').classList.add('hidden');
}

function showContextMenu(ev, stateRow, col, mode = 'cell') {
  ev.preventDefault();
  const menu = $('ctx-menu');
  menu.innerHTML = '';

  const item = (label, fn, opts = {}) => {
    const el = document.createElement('div');
    el.className = 'mi' + (opts.danger ? ' danger' : '');
    el.innerHTML = `<span>${label}</span>${opts.kbd ? `<kbd>${opts.kbd}</kbd>` : ''}`;
    el.addEventListener('click', () => {
      hideContextMenu();
      fn();
    });
    menu.appendChild(el);
  };
  const div = () => {
    const el = document.createElement('div');
    el.className = 'mdiv';
    menu.appendChild(el);
  };

  const display = stateRow - dataOffset();
  const bounds = selBounds();
  const multiCell = (bounds.r2 - bounds.r1 + 1) * (bounds.c2 - bounds.c1 + 1) > 1;
  const fullHeightSel = bounds.r1 === 0 && bounds.r2 >= displayedCount() - 1;
  const multipleCols = fullHeightSel && bounds.c2 > bounds.c1;
  const rowTargets = selectedStateRows();

  if (mode === 'column') {
    item(multipleCols ? 'Copy columns' : 'Copy column', () => copySelection(false), { kbd: 'Ctrl+C' });
    div();
    item('Insert column left', () => insertCol(col));
    item('Insert column right', () => insertCol(col + 1));
    item('Duplicate column', () => duplicateCol(col));
    item('Move column left', () => moveCol(col, -1));
    item('Move column right', () => moveCol(col, 1));
    if (state.headerRow) item('Rename column…', () => openRenameModal(col));
    item(multipleCols ? 'Delete columns' : 'Delete column', () => {
      if (multipleCols) deleteCols(bounds.c1, bounds.c2);
      else deleteCol(col);
    }, { danger: true });
    div();
    item('Sort column A → Z', () => sortByCol(col, true));
    item('Sort column Z → A', () => sortByCol(col, false));
    div();
    item('Clear cells', () => clearSelectionCells(), { kbd: 'Del' });
  } else if (mode === 'row') {
    item('Copy row(s)', () => copyRows(rowTargets.length ? rowTargets : [stateRow]), { kbd: 'Ctrl+C' });
    div();
    item('Insert row above', () => {
      insertRow(stateRow);
      focusCell(display, Math.max(col, 0));
    });
    item('Insert row below', () => {
      insertRow(stateRow + 1);
      focusCell(display + 1, Math.max(col, 0));
    });
    item('Duplicate row', () => duplicateRow(stateRow), { kbd: 'Ctrl+D' });
    item('Move row up', () => moveRow(stateRow, -1) && focusCell(display - 1, Math.max(col, 0)), { kbd: 'Alt+↑' });
    item('Move row down', () => moveRow(stateRow, 1) && focusCell(display + 1, Math.max(col, 0)), { kbd: 'Alt+↓' });
    item('Delete row(s)', () => deleteRows(rowTargets.length ? rowTargets : [stateRow]), { danger: true });
  } else {
    item(multiCell ? 'Copy selection' : 'Copy cell', () => copySelection(false), { kbd: 'Ctrl+C' });
    item(multiCell ? 'Cut selection' : 'Cut cell', () => copySelection(true), { kbd: 'Ctrl+X' });
    item('Paste', () => pasteClipboard(), { kbd: 'Ctrl+V' });
    div();
    item(multiCell ? 'Clear cells' : 'Clear cell', () => clearSelectionCells(), { kbd: 'Del' });
  }

  menu.classList.remove('hidden');
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(ev.clientX, window.innerWidth - r.width - 8) + 'px';
  menu.style.top = Math.min(ev.clientY, window.innerHeight - r.height - 8) + 'px';
}

/* ---------- find & replace ---------- */

function openFind(withReplace) {
  $('find-panel').classList.remove('hidden');
  $('replace-row').classList.toggle('hidden', !withReplace);
  $('find-input').focus();
  $('find-input').select();
}

function closeFind() {
  $('find-panel').classList.add('hidden');
  matches = [];
  matchIdx = -1;
  updateFindCount();
}

function updateFindCount() {
  $('find-count').textContent = matches.length ? `${matchIdx + 1}/${matches.length}` : '0/0';
}

function computeMatches() {
  matches = [];
  matchIdx = -1;
  const q = $('find-input').value;
  if (!q) {
    updateFindCount();
    return;
  }
  const cs = $('find-case').checked;
  const needle = cs ? q : q.toLowerCase();
  const off = dataOffset();
  for (let r = off; r < state.rows.length; r++) {
    const row = state.rows[r];
    for (let c = 0; c < state.colCount; c++) {
      const cell = String(row[c] ?? '');
      if ((cs ? cell : cell.toLowerCase()).includes(needle)) matches.push({ display: r - off, col: c });
      if (matches.length >= 200000) break;
    }
    if (matches.length >= 200000) break;
  }
  updateFindCount();
}

function gotoMatch(k) {
  if (!matches.length) return;
  matchIdx = ((k % matches.length) + matches.length) % matches.length;
  const m = matches[matchIdx];
  focusCell(m.display, m.col);
  const node = api.getDisplayedRowAtIndex(m.display);
  if (node) api.flashCells({ rowNodes: [node], columns: ['c' + m.col] });
  updateFindCount();
}

function replaceInCell(cell, q, rep, cs) {
  if (cs) return cell.split(q).join(rep);
  const esc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return cell.replace(new RegExp(esc, 'gi'), rep);
}

function replaceCurrent() {
  if (matchIdx < 0 || !matches.length) return;
  const q = $('find-input').value;
  if (!q) return;
  const m = matches[matchIdx];
  const stateRow = m.display + dataOffset();
  const row = state.rows[stateRow];
  const before = String(row[m.col] ?? '');
  const after = replaceInCell(before, q, $('replace-input').value, $('find-case').checked);
  if (before !== after) {
    row[m.col] = after;
    pushHistory(cellChangesEntry([{ stateRow, col: m.col, before, after }]));
    setDirty(true);
  }
  api.refreshCells({ force: true });
  const keep = matchIdx;
  computeMatches();
  if (matches.length) gotoMatch(Math.min(keep, matches.length - 1));
}

function replaceAll() {
  const q = $('find-input').value;
  if (!q) return;
  const rep = $('replace-input').value;
  const cs = $('find-case').checked;
  computeMatches();
  if (!matches.length) return;
  const off = dataOffset();
  const changes = [];
  for (const m of matches) {
    const stateRow = m.display + off;
    const row = state.rows[stateRow];
    const before = String(row[m.col] ?? '');
    const after = replaceInCell(before, q, rep, cs);
    if (before === after) continue;
    row[m.col] = after;
    changes.push({ stateRow, col: m.col, before, after });
  }
  if (!changes.length) return;
  pushHistory(cellChangesEntry(changes));
  setDirty(true);
  api.refreshCells({ force: true });
  computeMatches();
}

/* ---------- welcome / recent ---------- */

function hideWelcome() {
  $('welcome').classList.add('hidden');
}

async function loadRecentIntoWelcome() {
  const list = await window.csvpad.recentList();
  const box = $('w-recent');
  box.innerHTML = '';
  if (!list.length) return;
  const title = document.createElement('div');
  title.className = 'r-title';
  title.textContent = 'Recent';
  box.appendChild(title);
  for (const p of list.slice(0, 6)) {
    const b = document.createElement('button');
    b.className = 'r-item';
    const base = p.split(/[\\/]/).pop();
    b.textContent = base;
    const dir = document.createElement('small');
    dir.textContent = p.slice(0, p.length - base.length - 1);
    b.appendChild(dir);
    b.title = p;
    b.addEventListener('click', () => openFilePath(p));
    box.appendChild(b);
  }
}

/* ---------- events ---------- */

function wireEvents() {
  $('btn-new').addEventListener('click', () => confirmDiscard() && newDoc());
  $('btn-open').addEventListener('click', doOpen);
  $('btn-save').addEventListener('click', () => saveFile(false));
  $('btn-saveas').addEventListener('click', () => saveFile(true));
  $('btn-copy-csv').addEventListener('click', () => copyWholeTable('csv'));
  $('btn-copy-tsv').addEventListener('click', () => copyWholeTable('tsv'));
  $('btn-copy-md').addEventListener('click', () => copyWholeTable('md'));
  $('btn-find').addEventListener('click', () => openFind(!$('find-panel').classList.contains('hidden')));
  $('w-open').addEventListener('click', doOpen);
  $('w-new').addEventListener('click', newDoc);

  $('chk-header').addEventListener('change', (e) => {
    if (!state.loaded) return;
    state.headerRow = e.target.checked;
    refreshGrid();
  });

  $('btn-add-row').addEventListener('click', () => {
    if (!state.loaded) return;
    insertRow(state.rows.length);
    api.ensureIndexVisible(state.rows.length - dataOffset() - 1);
  });

  $('btn-add-col').addEventListener('click', () => {
    if (!state.loaded) return;
    insertCol(state.colCount);
  });

  /* find panel */
  $('find-input').addEventListener('input', () => {
    computeMatches();
    if (matches.length) gotoMatch(0);
  });
  $('find-case').addEventListener('change', () => {
    computeMatches();
    if (matches.length) gotoMatch(0);
  });
  $('find-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') gotoMatch(e.shiftKey ? matchIdx - 1 : matchIdx + 1);
  });
  $('find-next').addEventListener('click', () => gotoMatch(matchIdx + 1));
  $('find-prev').addEventListener('click', () => gotoMatch(matchIdx - 1));
  $('find-close').addEventListener('click', closeFind);
  $('btn-replace').addEventListener('click', replaceCurrent);
  $('btn-replace-all').addEventListener('click', replaceAll);

  /* rename modal */
  $('rename-ok').addEventListener('click', confirmRename);
  $('rename-cancel').addEventListener('click', closeModal);
  $('rename-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') confirmRename();
  });

  /* context menu dismissal */
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('#ctx-menu')) hideContextMenu();
  });

  /* column-header context menu (AG Grid's event carries no MouseEvent) */
  document.addEventListener('contextmenu', (e) => {
    if (!state.loaded) return;
    const target = e.target;
    const header = target && target.closest && target.closest('.ag-header-cell');
    if (!header) return;
    if (target.closest('.ag-header-cell-resize')) return;
    const colId = header.getAttribute('col-id');
    if (!colId || colId[0] !== 'c') return;
    e.preventDefault();
    e.stopPropagation();
    const col = parseInt(colId.slice(1), 10);
    const b = selBounds();
    const columnSelected = b.r1 === 0 && b.r2 >= displayedCount() - 1 && col >= b.c1 && col <= b.c2;
    if (!columnSelected) selectColumnAt(col, false);
    showContextMenu(e, 0, col, 'column');
  }, true);

  /* drag & drop */
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (!f || !confirmDiscard()) return;
    openFilePath(window.csvpad.pathForFile(f));
  });

  /* selection: mouse-down marks the anchor for cells, rows, columns and the corner */
  document.addEventListener('mousedown', (e) => {
    if (!state.loaded) return;
    if (e.button === 2) {
      // A right click must not collapse a bulk selection before its menu opens.
      mouseSelecting = true;
      const cell = e.target.closest && e.target.closest('.ag-cell');
      const rowEl = e.target.closest && e.target.closest('.ag-row[row-index]');
      if (cell && rowEl) ignoreFocusAt(Number(rowEl.getAttribute('row-index')), cell.getAttribute('col-id'));
      return;
    }
    if (e.button !== 0) return;
    mouseSelecting = true;
    const head = e.target.closest && e.target.closest('.ag-header-cell');
    if (!head || e.target.closest('.ag-header-cell-resize')) return;
    const colId = head.getAttribute('col-id');
    if (colId === '#') {
      selectAll();
    } else if (colId && colId[0] === 'c') {
      dragMode = 'col';
      selectColumnAt(parseInt(colId.slice(1), 10), e.shiftKey);
    }
  }, true);

  /* click-drag across column headers selects a column range */
  document.addEventListener('mouseover', (e) => {
    if (dragMode !== 'col' || !state.loaded) return;
    const head = e.target.closest && e.target.closest('.ag-header-cell');
    if (!head) return;
    const colId = head.getAttribute('col-id');
    if (!colId || colId[0] !== 'c') return;
    selection.ar = 0;
    selection.fr = Math.max(0, displayedCount() - 1);
    selection.fc = parseInt(colId.slice(1), 10);
    clampSelection();
    queuePaint();
  }, true);

  window.addEventListener('mouseup', () => {
    mouseSelecting = false;
    dragMode = null;
  }, true);

  /* shortcuts */
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const target = e.target;
    const typing = isTypingTarget(target);
    const inGrid = !!(target && target.closest && target.closest('.ag-root-wrapper'));
    if (mod && k === 'o') {
      e.preventDefault();
      doOpen();
    } else if (mod && k === 'n') {
      e.preventDefault();
      if (confirmDiscard()) newDoc();
    } else if (mod && e.shiftKey && k === 's') {
      e.preventDefault();
      saveFile(true);
    } else if (mod && k === 's') {
      e.preventDefault();
      saveFile(false);
    } else if (mod && k === 'f') {
      e.preventDefault();
      openFind(false);
    } else if (mod && k === 'h') {
      e.preventDefault();
      openFind(true);
    } else if (e.key === 'Escape') {
      hideContextMenu();
      if (copyRange) {
        copyRange = null;
        queuePaint();
      }
      if (!$('modal-backdrop').classList.contains('hidden')) closeModal();
      else if (!$('find-panel').classList.contains('hidden')) closeFind();
    } else if (state.loaded && api && !isEditing() && !typing && mod && (k === 'z' || k === 'y')) {
      e.preventDefault();
      e.stopPropagation();
      if (k === 'y' || e.shiftKey) redo();
      else undo();
    } else if (state.loaded && api && !isEditing()) {
      if (mod && k === 'a' && !typing) {
        e.preventDefault();
        e.stopPropagation();
        selectAll();
      } else if (mod && k === 'c' && !typing) {
        e.preventDefault();
        e.stopPropagation();
        copySelection(false);
      } else if (mod && k === 'x' && !typing) {
        e.preventDefault();
        e.stopPropagation();
        copySelection(true);
      } else if (mod && k === 'v' && !typing) {
        e.preventDefault();
        e.stopPropagation();
        pasteClipboard();
      } else if (inGrid && e.shiftKey && !mod && !e.altKey && e.key.startsWith('Arrow')) {
        e.preventDefault();
        e.stopPropagation();
        const dr = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        const dc = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        extendSelectionBy(dr, dc);
      } else if (inGrid && e.altKey && e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const fc = focusedCell();
        if (fc && moveRow(fc.stateRow, -1)) focusCell(fc.display - 1, fc.col);
      } else if (inGrid && e.altKey && e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        const fc = focusedCell();
        if (fc && moveRow(fc.stateRow, 1)) focusCell(fc.display + 1, fc.col);
      } else if (inGrid && mod && k === 'd') {
        e.preventDefault();
        e.stopPropagation();
        const fc = focusedCell();
        if (fc) duplicateRow(fc.stateRow);
      } else if (inGrid && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        e.stopPropagation();
        deleteSelection();
      }
    }
  }, true);
}

/* ---------- theme ---------- */

function applyOSTheme() {
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  $('grid').className = dark ? 'ag-theme-quartz-dark' : 'ag-theme-quartz';
}

/* ---------- boot ---------- */

document.addEventListener('DOMContentLoaded', () => {
  wireEvents();
  try {
    initGrid();
  } catch (err) {
    console.error('Grid init failed:', err);
  }
  applyOSTheme();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyOSTheme);
  loadRecentIntoWelcome();

  window.csvpad.onOpenFromMain((payload) => applyPayload(payload));
  window.csvpad.onSaveThenClose(async () => {
    if (await saveFile(false)) window.csvpad.closeNow();
  });

  updateTitle();
});

/* debug / probe hook */
window.__cp = {
  state,
  selection,
  openPath: openFilePath,
  newDoc,
  buildCsvText,
  focusCell,
  refreshGrid,
  copySelection,
  pasteClipboard,
  selectAll,
  selectRowAt,
  selectColumnAt,
  setSelection,
  copyWholeTable,
  history,
  undo,
  redo,
};
