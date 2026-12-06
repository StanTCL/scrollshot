// End-to-end test: loads the extension into Chromium, captures fixture pages, and checks the
// stitched output pixel by pixel. Run: node test/e2e.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

// Test copy of the extension with host permissions, since tests can't click the toolbar
// button to grant activeTab.
const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrollshot-ext-'));
fs.cpSync(root, extDir, { recursive: true, filter: (p) => !p.includes(`${path.sep}test`) && !p.includes('.git') });
const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
manifest.host_permissions = ['<all_urls>'];
fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify(manifest));

const server = http.createServer((req, res) => {
  const f = path.join(here, 'fixtures', path.basename(req.url));
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html' });
  fs.createReadStream(f).pipe(res);
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

const COLORS = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#800000', '#008000', '#000080', '#808000', '#800080', '#008080'];
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

let failures = 0;
function check(name, cond, detail = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!cond) failures++;
}

const dpr = Number(process.env.DPR || 1);
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1000, height: 700 },
  // A real device scale factor (Playwright's deviceScaleFactor is page emulation, which
  // captureVisibleTab ignores — like a real user's zoom-free 1x screen).
  args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, `--force-device-scale-factor=${dpr}`],
});
let [sw] = context.serviceWorkers();
if (!sw) sw = await context.waitForEvent('serviceworker');

/** Capture `url` and return {width, height, column(x) -> [[r,g,b] per row], meta, notice}. */
async function capture(url, mode = 'full', setup) {
  const page = await context.newPage();
  await page.goto(`${base}/${url}`);
  if (setup) await page.evaluate(setup);
  await page.bringToFront();
  const viewerP = context.waitForEvent('page', { timeout: 60_000 });
  const res = await sw.evaluate(async (mode) => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    try { return await self.startCapture(tab.id, mode); } catch (e) { return { ok: false, error: e.message }; }
  }, mode);
  if (!res.ok) throw new Error(res.error);
  const viewer = await viewerP;
  await viewer.waitForSelector('body[data-state="ready"]', { timeout: 60_000 });
  const out = await viewer.evaluate(() => {
    const imgs = [...document.querySelectorAll('#stage img')];
    const w = imgs[0].naturalWidth;
    const h = imgs.reduce((s, i) => s + i.naturalHeight, 0);
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext('2d');
    let y = 0;
    for (const i of imgs) { ctx.drawImage(i, 0, y); y += i.naturalHeight; }
    const cols = {};
    for (const x of [5, Math.floor(w / 2), w - 5]) {
      const d = ctx.getImageData(x, 0, 1, h).data;
      cols[x] = Array.from({ length: h }, (_, r) => [d[r * 4], d[r * 4 + 1], d[r * 4 + 2]]);
    }
    return { w, h, parts: imgs.length, cols, meta: document.getElementById('meta').textContent, notice: document.getElementById('notice').textContent };
  });
  // Page state must be restored.
  const restored = await page.evaluate(() => ({
    y: window.scrollY,
    hdrOpacity: document.getElementById('hdr')?.style.opacity ?? '',
    sticky: document.getElementById('sticky')?.style.position ?? '',
  }));
  await viewer.close();
  return { ...out, page, restored };
}

const near = (a, b, tol = 8) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const countRows = (col, rgb) => col.filter((p) => near(p, rgb)).length;

try {
  // 1. Long page with fixed header + sticky element, starting scrolled partway down.
  {
    const r = await capture('long.html', 'full', () => window.scrollTo(0, 1234));
    const s = dpr;
    console.log(`long.html → ${r.w}×${r.h}, ${r.meta}`);
    const expectedH = (5000 + 40) * s;
    check('long: full height captured', r.h === expectedH, `${r.h} vs ${expectedH}`);
    const col = r.cols[Math.floor(r.w / 2)];
    check('long: fixed header appears exactly once', countRows(col, [255, 0, 255]) === 60 * s, `${countRows(col, [255, 0, 255])} rows`);
    check('long: sticky element appears exactly once', countRows(col, [0, 255, 255]) === 40 * s, `${countRows(col, [0, 255, 255])} rows`);
    let bandsOk = true;
    COLORS.forEach((c, i) => {
      const yCss = i * 500 + 250 + (i > 2 ? 40 : 0);
      if (!near(col[yCss * s], hex(c))) { bandsOk = false; console.log(`   band ${i} at ${yCss}: got ${col[yCss * s]} want ${hex(c)}`); }
    });
    check('long: every band is in the right place', bandsOk);
    // Every band should be exactly 500px tall → seams line up with no gaps/duplication.
    const seamsOk = COLORS.every((c) => {
      const n = countRows(col, hex(c));
      return c === '#ff0000' ? n === 440 * s : n === 500 * s;
    });
    check('long: no gaps or duplicated rows at seams', seamsOk, COLORS.map((c) => countRows(col, hex(c)) / s).join(','));
    check('long: scroll position restored', r.restored.y === 1234, `scrollY=${r.restored.y}`);
    check('long: page styles restored', r.restored.hdrOpacity === '' && r.restored.sticky === '');
    await r.page.close();
  }

  // 2. App layout: body doesn't scroll, <main> does.
  {
    const r = await capture('app.html');
    console.log(`app.html → ${r.w}×${r.h}, ${r.meta}`);
    check('app: detected inner scroll panel', r.meta.includes('inner scroll area'));
    check('app: output is the panel, full height', r.h === 4000 * dpr, `${r.h}`);
    const col = r.cols[5];
    check('app: no nav/header in output', countRows(col, [153, 153, 153]) === 0 && countRows(col, [34, 34, 34]) === 0);
    const seams = COLORS.map((c) => countRows(col, hex(c)) / dpr);
    check('app: each band exactly 400px', seams.every((n) => n === 400), seams.join(','));
    await r.page.close();
  }

  // 3. Scroll panel living inside a position:fixed shell must not be hidden.
  {
    const r = await capture('fixed-shell.html');
    console.log(`fixed-shell.html → ${r.w}×${r.h}, ${r.meta}`);
    const col = r.cols[Math.floor(r.w / 2)];
    const seams = COLORS.slice(0, 6).map((c) => countRows(col, hex(c)) / dpr);
    check('fixed-shell: panel stays visible on every frame', r.h === 1800 * dpr && seams.every((n) => n === 300), `${r.h} ${seams.join(',')}`);
    await r.page.close();
  }

  // 4. Short page: one frame.
  {
    const r = await capture('short.html');
    console.log(`short.html → ${r.w}×${r.h}, ${r.meta}`);
    check('short: single viewport', r.h === 700 * dpr && r.meta.includes('1 frame'), `${r.h}`);
    await r.page.close();
  }

  // 5. Visible-area mode on the long page.
  {
    const r = await capture('long.html', 'visible', () => window.scrollTo(0, 600));
    console.log(`long.html (visible) → ${r.w}×${r.h}, ${r.meta}`);
    const col = r.cols[Math.floor(r.w / 2)];
    check('visible: just the viewport, at current scroll', r.h === 700 * dpr && near(col[200 * dpr], hex('#00ff00')), `${r.h}`);
    await r.page.close();
  }

  // 6. Very tall page: stops at the 30,000px cap and splits into parts beyond canvas limits.
  {
    const r = await capture('tall.html');
    console.log(`tall.html → ${r.w}×${r.h} in ${r.parts} part(s), ${r.meta}`);
    check('tall: capped at 30000px', r.h === 30000 * dpr, `${r.h}`);
    check('tall: split into parts when > 32000 device px', r.parts === Math.ceil((30000 * dpr) / Math.min(32000, Math.floor(200e6 / r.w))), `${r.parts} parts`);
    const col = r.cols[5];
    const red = countRows(col, [255, 0, 0]) / dpr, blue = countRows(col, [0, 0, 255]) / dpr;
    check('tall: seamless across parts', red === 15000 && blue === 15000, `${red}/${blue}`);
    await r.page.close();
  }

  // 7. Restricted page gives a clear error.
  {
    const page = await context.newPage();
    await page.goto('chrome://version');
    await page.bringToFront();
    const res = await sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      try { await self.startCapture(tab.id, 'full'); return 'no error'; } catch (e) { return e.message; }
    });
    check('restricted: friendly error', /doesn't allow/.test(res), res);
    await page.close();
  }
} catch (e) {
  console.error(e);
  failures++;
} finally {
  await context.close();
  server.close();
  fs.rmSync(extDir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
