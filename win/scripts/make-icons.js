// Built by Hari - MIT License
'use strict';
// Turns an icon SVG into the files the app and the installer use. Runs under Electron with NO visible window (offscreen render):
//   npx electron scripts/make-icons.js <icon.svg> <out folder> <name>
// Writes <name>-16.png ... <name>-1024.png and <name>.ico (16 to 256; small sizes as classic bitmaps, 256 as PNG).
// At 32 px and below the "detail" group (grid, haze) is dropped and the "face" group is drawn larger, so the icon stays clear on the taskbar.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { app, BrowserWindow } = require('electron');

const PNG_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256, 512, 1024];
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

/** Decode an 8-bit RGBA, non-interlaced PNG (what Electron writes) to straight RGBA bytes. */
function decodePng(buf) {
  let p = 8; let w = 0; let h = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p); const type = buf.toString('latin1', p + 4, p + 8); const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) throw new Error('unexpected PNG format'); }
    if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)); const bpp = 4; const stride = w * bpp; const out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]; const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0; const b = y ? out[(y - 1) * stride + x] : 0; const c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c); const pb = Math.abs(a - c); const pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * stride + x] = v & 255;
    }
  }
  return { w, h, rgba: out };
}

/** One classic icon image: 32-bit bitmap (bottom-up BGRA) followed by an empty 1-bit mask. */
function bmpEntry(png) {
  const { w, h, rgba } = decodePng(png);
  const maskRow = Math.ceil(w / 32) * 4; const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0); head.writeInt32LE(w, 4); head.writeInt32LE(h * 2, 8); head.writeUInt16LE(1, 12); head.writeUInt16LE(32, 14); head.writeUInt32LE(w * h * 4 + maskRow * h, 20);
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = (y * w + x) * 4; const d = ((h - 1 - y) * w + x) * 4;
    px[d] = rgba[s + 2]; px[d + 1] = rgba[s + 1]; px[d + 2] = rgba[s]; px[d + 3] = rgba[s + 3];
  }
  return Buffer.concat([head, px, Buffer.alloc(maskRow * h)]);
}

/** images: [{size, png}] -> .ico file bytes. */
function buildIco(images) {
  const blobs = images.map((i) => (i.size >= 256 ? i.png : bmpEntry(i.png)));
  const dir = Buffer.alloc(6 + 16 * images.length); dir.writeUInt16LE(1, 2); dir.writeUInt16LE(images.length, 4);
  let off = dir.length;
  images.forEach((img, i) => {
    const e = 6 + 16 * i; dir[e] = img.size >= 256 ? 0 : img.size; dir[e + 1] = img.size >= 256 ? 0 : img.size;
    dir.writeUInt16LE(1, e + 4); dir.writeUInt16LE(32, e + 6); dir.writeUInt32LE(blobs[i].length, e + 8); dir.writeUInt32LE(off, e + 12); off += blobs[i].length;
  });
  return Buffer.concat([dir, ...blobs]);
}

/** The small-size drawing: no grid or haze, and the face a little larger. */
function simplify(svg) {
  return svg.replace(/<g id="detail"[\s\S]*?<\/g>/, '').replace('<g id="face"', '<g id="face" transform="translate(512 512) scale(1.16) translate(-512 -512)"');
}

async function render(win, svg, size) {
  const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:${size}px;height:${size}px}</style>${svg.replace(/<\?xml[^>]*\?>/, '')}`;
  win.setContentSize(size, size);
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 250));
  let img = await win.webContents.capturePage();
  const got = img.getSize();
  if (got.width !== size || got.height !== size) img = img.resize({ width: size, height: size, quality: 'best' });
  return img.toPNG();
}

if (process.versions.electron) {
  const [src, outDir, name] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!src || !outDir || !name) { console.error('usage: electron scripts/make-icons.js <icon.svg> <out folder> <name>'); app.exit(2); } else {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('force-device-scale-factor', '1');
    app.setPath('userData', path.join(app.getPath('temp'), 'hariai-make-icons'));
    app.whenReady().then(async () => {
      const svg = fs.readFileSync(src, 'utf8');
      fs.mkdirSync(outDir, { recursive: true });
      // Never shown: an offscreen page with a see-through background.
      const win = new BrowserWindow({ show: false, frame: false, transparent: true, skipTaskbar: true, focusable: false, width: 64, height: 64, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true } });
      const pngs = {};
      for (const size of PNG_SIZES) {
        // Draw at 4x and scale down for the small sizes: smoother edges than drawing 16 px directly.
        const small = size <= 32; const draw = size < 256 ? size * 4 : size;
        const big = await render(win, small ? simplify(svg) : svg, draw);
        pngs[size] = draw === size ? big : require('electron').nativeImage.createFromBuffer(big).resize({ width: size, height: size, quality: 'best' }).toPNG();
        fs.writeFileSync(path.join(outDir, `${name}-${size}.png`), pngs[size]);
      }
      fs.writeFileSync(path.join(outDir, `${name}.ico`), buildIco(ICO_SIZES.map((size) => ({ size, png: pngs[size] }))));
      console.log(`icons written to ${outDir}`);
      win.destroy(); app.exit(0);
    }).catch((e) => { console.error(e); app.exit(1); });
  }
}
module.exports = { decodePng, bmpEntry, buildIco, simplify, PNG_SIZES, ICO_SIZES };
