import { getJob } from './lib/db.js';

// Chrome caps a canvas at 32,767px per side and ~268M pixels total. Stay comfortably under both
// and split taller captures into several images.
const MAX_SIDE = 32000;
const MAX_AREA = 200_000_000;

const $ = (id) => document.getElementById(id);
let parts = []; // [{canvas, png: Blob}]
let baseName = 'screenshot';

function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 2200);
}

function fail(message) {
  const l = $('loading');
  l.textContent = message;
  l.classList.add('error');
  document.body.dataset.state = 'error';
}

function fileBase(title, url) {
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch {}
  const name = (title || host || 'screenshot').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${name} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`;
}

const toBlob = (canvas, type, quality) => new Promise((resolve, reject) => {
  canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Image encoding failed'))), type, quality);
});

/**
 * Stitch frames into one or more canvases. Each frame contributes only the rows not already
 * covered by an earlier frame, so the fixed header in frame 0 is preserved and the final
 * (clamped, overlapping) frame only adds the new rows at the bottom.
 */
async function stitch(job) {
  const bitmaps = await Promise.all(job.frames.map((f) => createImageBitmap(f.blob)));
  const scale = bitmaps[0].width / job.innerWidth; // device pixels per CSS px (DPR × zoom)
  const { clip } = job;
  const y0 = job.frames[0].y;
  const cssHeight = Math.max(...job.frames.map((f) => f.y)) - y0 + clip.height;

  const outW = Math.max(1, Math.round(clip.width * scale));
  const outH = Math.max(1, Math.round(cssHeight * scale));
  const partH = Math.min(MAX_SIDE, Math.floor(MAX_AREA / outW));
  const srcX = Math.round(clip.x * scale);

  const canvases = [];
  for (let top = 0; top < outH; top += partH) {
    const c = document.createElement('canvas');
    c.width = outW;
    c.height = Math.min(partH, outH - top);
    c._top = top;
    canvases.push(c);
  }
  const ctxs = canvases.map((c) => c.getContext('2d'));

  let coveredTo = 0; // in output device px
  job.frames.forEach((f, i) => {
    const frameTop = Math.round((f.y - y0) * scale);
    const frameBottom = Math.round((f.y - y0 + clip.height) * scale);
    const from = Math.max(frameTop, coveredTo);
    if (frameBottom <= from) return;
    const h = frameBottom - from;
    const srcY = Math.round(clip.y * scale) + (from - frameTop);
    canvases.forEach((c, k) => {
      // drawImage clips to the canvas, so just offset into each part it might touch.
      if (from + h <= c._top || from >= c._top + c.height) return;
      ctxs[k].drawImage(bitmaps[i], srcX, srcY, outW, h, 0, from - c._top, outW, h);
    });
    coveredTo = frameBottom;
  });
  bitmaps.forEach((b) => b.close());
  return { canvases, outW, outH };
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

async function main() {
  const id = new URLSearchParams(location.search).get('job');
  const job = id && (await getJob(id).catch(() => null));
  if (!job) return fail('This screenshot is no longer available. Captures are kept for your 3 most recent screenshots.');

  baseName = fileBase(job.title, job.url);
  document.title = `ScrollShot — ${job.title || job.url}`;
  const titleEl = $('page-title');
  titleEl.textContent = job.title || job.url;
  titleEl.href = job.url;
  titleEl.title = job.url;

  const { canvases, outW, outH } = await stitch(job);
  parts = await Promise.all(canvases.map(async (canvas) => ({ canvas, png: await toBlob(canvas, 'image/png') })));

  const stage = $('stage');
  stage.textContent = '';
  parts.forEach((p, i) => {
    if (parts.length > 1) {
      const label = document.createElement('div');
      label.className = 'part-label';
      label.textContent = `Part ${i + 1} of ${parts.length}`;
      stage.append(label);
    }
    const img = document.createElement('img');
    img.src = URL.createObjectURL(p.png);
    img.alt = `Screenshot of ${job.title || job.url}${parts.length > 1 ? ` (part ${i + 1})` : ''}`;
    img.addEventListener('click', () => stage.classList.toggle('actual'));
    stage.append(img);
  });

  const mb = parts.reduce((s, p) => s + p.png.size, 0) / 1048576;
  const where = job.kind === 'element' ? ' · captured inner scroll area' : '';
  $('meta').textContent = `${outW} × ${outH}px · ${job.frames.length} frame${job.frames.length === 1 ? '' : 's'} · ${mb.toFixed(1)} MB PNG${where}`;

  const notes = [];
  if (job.truncated) notes.push(`This page is taller than ${job.maxHeight.toLocaleString()}px (or keeps loading more content), so the capture was stopped there.`);
  if (parts.length > 1) notes.push(`The image is too tall for a single file, so it was split into ${parts.length} parts. Downloads produce one file per part.`);
  if (notes.length) { $('notice').textContent = notes.join(' '); $('notice').hidden = false; }

  const copyBtn = $('copy');
  copyBtn.disabled = parts.length > 1;
  if (parts.length > 1) copyBtn.title = 'Too tall to copy as one image — download instead';
  $('dl-png').disabled = false;
  $('dl-jpg').disabled = false;

  document.body.dataset.state = 'ready';
}

const suffix = (i) => (parts.length > 1 ? ` (part ${i + 1})` : '');

$('dl-png').addEventListener('click', () => {
  parts.forEach((p, i) => download(p.png, `${baseName}${suffix(i)}.png`));
});

$('dl-jpg').addEventListener('click', async () => {
  for (const [i, p] of parts.entries()) {
    // JPEG has no alpha; paint onto white so transparent areas don't turn black.
    const c = document.createElement('canvas');
    c.width = p.canvas.width;
    c.height = p.canvas.height;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(p.canvas, 0, 0);
    download(await toBlob(c, 'image/jpeg', 0.92), `${baseName}${suffix(i)}.jpg`);
  }
});

$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': parts[0].png })]);
    toast('Copied to clipboard');
  } catch (e) {
    toast(`Couldn't copy: ${e.message}`);
  }
});

main().catch((e) => fail(`Something went wrong while stitching: ${e.message}`));
