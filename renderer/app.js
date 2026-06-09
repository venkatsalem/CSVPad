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
  updateStatus();
}

function initGrid() {
  api = agGrid.createGrid($('grid'), {
    columnDefs: [],
    rowData: [],
    defaultColDef: { resizable: true, sortable: false, minWidth: 70, width: 150 },
    rowSelection: { mode: 'multiRow', checkboxes: false, headerCheckbox: false, enableClickSelection: true },
    undoRedoCellEditing: true,
    undoRedoCellEditingLimit: 200,
    stopEditingWhenCellsLoseFocus: true,
    suppressMovableColumns: true,
    preventDefaultOnContextMenu: true,
    headerHeight: 30,
    rowHeight: 28,
    onCellFocused: (p) => {
      if (p.rowIndex == null || !p.column || p.column.getColId() === '#') {
        $('st-pos').textContent = '';
        return;
      }
      const c = parseInt(p.column.getColId().slice(1), 10);
      $('st-pos').textContent = `R${p.rowIndex + 1} : ${colLetter(c)}`;
    },
    onCellContextMenu: (p) => {
      const colId = p.column.getColId();
      if (colId !== '#') api.setFocusedCell(p.rowIndex, colId);
      showContextMenu(p.event, p.node.data.__i, colId === '#' ? -1 : parseInt(colId.slice(1), 10));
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
  state.rows.splice(at, 0, new Array(state.colCount).fill(''));
  setDirty(true);
  refreshGrid();
}

function selectedStateRows() {
  const sel = api.getSelectedNodes().map((n) => n.data.__i);
  if (sel.length) return sel.sort((a, b) => a - b);
  const fc = focusedCell();
  return fc ? [fc.stateRow] : [];
}

function deleteRows(stateIdxs) {
  if (!stateIdxs.length) return;
  [...stateIdxs].sort((a, b) => b - a).forEach((i) => state.rows.splice(i, 1));
  setDirty(true);
  refreshGrid();
}

function duplicateRow(stateIdx) {
  state.rows.splice(stateIdx + 1, 0, [...(state.rows[stateIdx] || [])]);
  setDirty(true);
  refreshGrid();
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
  return true;
}

function insertCol(at) {
  state.rows.forEach((r) => r.splice(Math.min(at, r.length), 0, ''));
  state.colCount++;
  setDirty(true);
  refreshGrid();
}

function deleteCol(i) {
  if (state.colCount <= 1) return;
  state.rows.forEach((r) => {
    if (i < r.length) r.splice(i, 1);
  });
  state.colCount--;
  setDirty(true);
  refreshGrid();
}

function duplicateCol(i) {
  state.rows.forEach((r) => r.splice(Math.min(i + 1, r.length), 0, r[i] ?? ''));
  state.colCount++;
  setDirty(true);
  refreshGrid();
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
}

function sortByCol(i, asc) {
  const off = dataOffset();
  const body = state.rows.slice(off);
  body.sort((ra, rb) => {
    const a = String(ra[i] ?? '');
    const b = String(rb[i] ?? '');
    const cmp = a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    return asc ? cmp : -cmp;
  });
  state.rows = state.rows.slice(0, off).concat(body);
  setDirty(true);
  refreshGrid();
}

function clearFocusedCell() {
  const fc = focusedCell();
  if (!fc) return;
  const row = state.rows[fc.stateRow];
  if (!row || (row[fc.col] ?? '') === '') return;
  row[fc.col] = '';
  setDirty(true);
  api.refreshCells({ force: true });
}

/* ---------- clipboard ---------- */

function copyRows(stateIdxs) {
  const rows = stateIdxs.map((i) => (state.rows[i] || []).map((c) => (c == null ? '' : String(c))));
  if (!rows.length) return;
  window.csvpad.clipWrite(Papa.unparse(rows, { delimiter: '\t', newline: '\r\n' }));
}

function copyCell(cut) {
  const fc = focusedCell();
  if (!fc) return;
  const v = String(state.rows[fc.stateRow]?.[fc.col] ?? '');
  window.csvpad.clipWrite(v);
  if (cut && v !== '') {
    state.rows[fc.stateRow][fc.col] = '';
    setDirty(true);
    api.refreshCells({ force: true });
  }
}

/*
 * Clicking a cell also selects its row, so a bare Ctrl+C copies the focused
 * CELL; only an explicit multi-row selection (Ctrl/Shift+click) copies rows.
 */
function smartCopy(cut) {
  const sel = api.getSelectedNodes();
  if (sel.length > 1) {
    const idxs = sel.map((n) => n.data.__i).sort((a, b) => a - b);
    copyRows(idxs);
    if (cut) {
      idxs.forEach((i) => { state.rows[i] = new Array(state.colCount).fill(''); });
      setDirty(true);
      api.refreshCells({ force: true });
    }
  } else {
    copyCell(cut);
  }
}

async function pasteClipboard() {
  const text = await window.csvpad.clipRead();
  if (!text) return;
  const fc = focusedCell();
  if (!fc) return;
  const block = Papa.parse(text.replace(/(\r\n|\r|\n)$/, ''), { header: false, dynamicTyping: false }).data;
  if (!block.length) return;
  if (block.length === 1 && block[0].length === 1) {
    state.rows[fc.stateRow][fc.col] = block[0][0];
    setDirty(true);
    api.refreshCells({ force: true });
    return;
  }
  let structural = false;
  const needRows = fc.stateRow + block.length - state.rows.length;
  for (let i = 0; i < needRows; i++) {
    state.rows.push(new Array(state.colCount).fill(''));
    structural = true;
  }
  const blockW = Math.max(...block.map((r) => r.length));
  if (state.colCount < fc.col + blockW) {
    state.colCount = fc.col + blockW;
    structural = true;
  }
  block.forEach((brow, ri) => {
    const row = state.rows[fc.stateRow + ri];
    brow.forEach((v, ci) => { row[fc.col + ci] = v; });
  });
  setDirty(true);
  if (structural) refreshGrid();
  else api.refreshCells({ force: true });
  focusCell(fc.display, fc.col);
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
  if (renameColIdx < 0 || !state.headerRow) return closeModal();
  const row = state.rows[0];
  while (row.length <= renameColIdx) row.push('');
  row[renameColIdx] = $('rename-input').value;
  setDirty(true);
  closeModal();
  refreshGrid();
}

/* ---------- context menu ---------- */

function hideContextMenu() {
  $('ctx-menu').classList.add('hidden');
}

function showContextMenu(ev, stateRow, col) {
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
  if (col >= 0) {
    item('Copy cell', () => copyCell(false), { kbd: 'Ctrl+C' });
    item('Cut cell', () => copyCell(true), { kbd: 'Ctrl+X' });
    item('Paste', () => pasteClipboard(), { kbd: 'Ctrl+V' });
  }
  item('Copy row(s)', () => {
    const sel = api.getSelectedNodes().map((n) => n.data.__i);
    copyRows(sel.length ? sel.sort((a, b) => a - b) : [stateRow]);
  });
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
  item('Delete row(s)', () => deleteRows(selectedStateRows().length ? selectedStateRows() : [stateRow]), { danger: true });

  if (col >= 0) {
    div();
    item('Insert column left', () => insertCol(col));
    item('Insert column right', () => insertCol(col + 1));
    item('Duplicate column', () => duplicateCol(col));
    item('Move column left', () => moveCol(col, -1));
    item('Move column right', () => moveCol(col, 1));
    if (state.headerRow) item('Rename column…', () => openRenameModal(col));
    item('Delete column', () => deleteCol(col), { danger: true });
    div();
    item('Sort column A → Z', () => sortByCol(col, true));
    item('Sort column Z → A', () => sortByCol(col, false));
    div();
    item('Clear cell', () => clearFocusedCell(), { kbd: 'Del' });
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
  const row = state.rows[m.display + dataOffset()];
  row[m.col] = replaceInCell(String(row[m.col] ?? ''), q, $('replace-input').value, $('find-case').checked);
  setDirty(true);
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
  for (const m of matches) {
    const row = state.rows[m.display + off];
    row[m.col] = replaceInCell(String(row[m.col] ?? ''), q, rep, cs);
  }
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
    state.rows.push(new Array(state.colCount).fill(''));
    setDirty(true);
    refreshGrid();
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

  /* drag & drop */
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (!f || !confirmDiscard()) return;
    openFilePath(window.csvpad.pathForFile(f));
  });

  /* shortcuts */
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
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
      if (!$('modal-backdrop').classList.contains('hidden')) closeModal();
      else if (!$('find-panel').classList.contains('hidden')) closeFind();
    } else if (state.loaded && api && !isEditing()) {
      const inGrid = e.target.closest && e.target.closest('.ag-root-wrapper');
      if (e.altKey && e.key === 'ArrowUp') {
        e.preventDefault();
        const fc = focusedCell();
        if (fc && moveRow(fc.stateRow, -1)) focusCell(fc.display - 1, fc.col);
      } else if (e.altKey && e.key === 'ArrowDown') {
        e.preventDefault();
        const fc = focusedCell();
        if (fc && moveRow(fc.stateRow, 1)) focusCell(fc.display + 1, fc.col);
      } else if (mod && k === 'c' && inGrid) {
        e.preventDefault();
        smartCopy(false);
      } else if (mod && k === 'x' && inGrid) {
        e.preventDefault();
        smartCopy(true);
      } else if (mod && k === 'v' && inGrid) {
        e.preventDefault();
        pasteClipboard();
      } else if (mod && k === 'd') {
        e.preventDefault();
        const fc = focusedCell();
        if (fc) duplicateRow(fc.stateRow);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && inGrid) {
        e.preventDefault();
        clearFocusedCell();
      }
    }
  });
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
window.__cp = { state, openPath: openFilePath, newDoc, buildCsvText, focusCell, smartCopy, pasteClipboard };
