// Combines build/tmp-<size>.png (from make-icon.ps1) into build/icon.ico.
// png-to-ico v3: the function is on .default, not the module itself.
const fs = require('fs');
const path = require('path');
const pngToIco = require('png-to-ico').default;

const files = [256, 128, 64, 48, 32, 16].map((s) => path.join(__dirname, `tmp-${s}.png`));
pngToIco(files).then((buf) => {
  fs.writeFileSync(path.join(__dirname, 'icon.ico'), buf);
  console.log('Wrote build/icon.ico,', buf.length, 'bytes');
});
