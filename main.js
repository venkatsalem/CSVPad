const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const jschardet = require('jschardet');
const iconv = require('iconv-lite');

let win = null;
let isDirty = false;
let forceClose = false;

/* ---------- recent files ---------- */

const recentFile = () => path.join(app.getPath('userData'), 'recent.json');

function loadRecent() {
  try { return JSON.parse(fs.readFileSync(recentFile(), 'utf8')); } catch { return []; }
}

function pushRecent(p) {
  const list = loadRecent().filter((x) => x !== p);
  list.unshift(p);
  try { fs.writeFileSync(recentFile(), JSON.stringify(list.slice(0, 10), null, 2)); } catch {}
}

/* ---------- encoding ---------- */

function decodeBuffer(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf)
    return { text: buf.subarray(3).toString('utf8'), encoding: 'utf-8', bom: true };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe)
    return { text: buf.subarray(2).toString('utf16le'), encoding: 'utf-16le', bom: true };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const sw = Buffer.from(buf.subarray(2));
    sw.swap16();
    return { text: sw.toString('utf16le'), encoding: 'utf-16be', bom: true };
  }
  const guess = (jschardet.detect(buf.subarray(0, 1024 * 1024)).encoding || 'utf-8').toLowerCase();
  if (guess === 'ascii' || guess === 'utf-8')
    return { text: buf.toString('utf8'), encoding: 'utf-8', bom: false };
  if (iconv.encodingExists(guess))
    return { text: iconv.decode(buf, guess), encoding: guess, bom: false };
  return { text: buf.toString('utf8'), encoding: 'utf-8', bom: false };
}

function encodeText(text, encoding, bom) {
  if (encoding === 'utf-16le') {
    const b = Buffer.from(text, 'utf16le');
    return bom ? Buffer.concat([Buffer.from([0xff, 0xfe]), b]) : b;
  }
  if (encoding === 'utf-16be') {
    const b = Buffer.from(text, 'utf16le');
    b.swap16();
    return bom ? Buffer.concat([Buffer.from([0xfe, 0xff]), b]) : b;
  }
  if (encoding !== 'utf-8' && iconv.encodingExists(encoding)) return iconv.encode(text, encoding);
  const b = Buffer.from(text, 'utf8');
  return bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), b]) : b;
}

function readCsv(filePath) {
  const buf = fs.readFileSync(filePath);
  const { text, encoding, bom } = decodeBuffer(buf);
  const newline = text.includes('\r\n') ? '\r\n' : text.includes('\r') && !text.includes('\n') ? '\r' : '\n';
  pushRecent(filePath);
  return { path: filePath, name: path.basename(filePath), text, encoding, bom, newline, size: buf.length };
}

/* ---------- window ---------- */

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 840,
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#15171c' : '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      win.webContents.toggleDevTools();
      e.preventDefault();
    }
  });

  win.on('close', (e) => {
    if (!isDirty || forceClose) return;
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      title: 'Unsaved changes',
      message: 'You have unsaved changes. Save before closing?',
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (choice === 0) win.webContents.send('app:save-then-close');
    else if (choice === 1) {
      forceClose = true;
      win.close();
    }
  });

  win.webContents.on('did-finish-load', () => {
    // file passed on the command line (double-click / "Open with")
    const args = process.argv.slice(app.isPackaged ? 1 : 2);
    const fileArg = args.find((a) => !a.startsWith('-') && fs.existsSync(a) && fs.statSync(a).isFile());
    if (fileArg) {
      try { win.webContents.send('file:open-from-main', readCsv(path.resolve(fileArg))); } catch {}
    }
  });

}

app.whenReady().then(() => {
  app.setAppUserModelId('com.csvpad.app');
  nativeTheme.themeSource = 'system';
  createWindow();
});

app.on('window-all-closed', () => app.quit());

/* ---------- IPC ---------- */

ipcMain.handle('file:open-dialog', async () => {
  const r = await dialog.showOpenDialog(win, {
    filters: [
      { name: 'CSV / delimited files', extensions: ['csv', 'tsv', 'txt', 'tab', 'psv'] },
      { name: 'All files', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  try { return readCsv(r.filePaths[0]); } catch (e) { return { error: e.message }; }
});

ipcMain.handle('file:open-path', async (e, p) => {
  if (!p || !fs.existsSync(p)) return { error: 'File not found: ' + p };
  try { return readCsv(p); } catch (err) { return { error: err.message }; }
});

ipcMain.handle('file:save', async (e, { filePath, text, encoding, bom }) => {
  try {
    fs.writeFileSync(filePath, encodeText(text, encoding, bom));
    pushRecent(filePath);
    return { ok: true, path: filePath };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('file:save-as', async (e, { suggestedName, text, encoding, bom }) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: suggestedName || 'untitled.csv',
    filters: [
      { name: 'CSV', extensions: ['csv'] },
      { name: 'TSV', extensions: ['tsv'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePath) return null;
  try {
    fs.writeFileSync(r.filePath, encodeText(text, encoding, bom));
    pushRecent(r.filePath);
    return { ok: true, path: r.filePath, name: path.basename(r.filePath) };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('recent:list', () => loadRecent().filter((p) => fs.existsSync(p)));

ipcMain.on('clip:write', (e, text) => clipboard.writeText(String(text ?? '')));

ipcMain.handle('clip:read', () => clipboard.readText());

ipcMain.on('doc:dirty', (e, d) => { isDirty = !!d; });

ipcMain.on('app:close-now', () => {
  forceClose = true;
  if (win) win.close();
});
