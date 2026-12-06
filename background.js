import { putJob, pruneJobs } from './lib/db.js';

// Chrome allows at most 2 captureVisibleTab calls per second per extension.
const MIN_CAPTURE_INTERVAL_MS = 550;
// Safety cap for infinite-scroll pages (CSS px). Viewer splits output beyond canvas limits.
const MAX_CAPTURE_HEIGHT = 30000;
const MAX_FRAMES = 150;

const RESTRICTED = [
  /^chrome:/, /^edge:/, /^brave:/, /^about:/, /^devtools:/, /^view-source:/,
  /^chrome-extension:/, /^https:\/\/chromewebstore\.google\.com/, /^https:\/\/chrome\.google\.com\/webstore/,
  /^https:\/\/microsoftedge\.microsoft\.com\/addons/,
];

let busy = false;
let lastCaptureAt = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run a method of window.__scrollshot (content.js) in the tab and return its result. */
async function call(tabId, method, arg) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (m, a) => window.__scrollshot[m](a),
    args: [method, arg ?? null],
  });
  if (res?.error) throw new Error(res.error.message || String(res.error));
  return res?.result;
}

async function captureFrame(windowId) {
  const wait = lastCaptureAt + MIN_CAPTURE_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastCaptureAt = Date.now();
  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  return (await fetch(dataUrl)).blob();
}

function setBadge(text, color = '#2563eb') {
  chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
  chrome.action.setBadgeText({ text }).catch(() => {});
}

function broadcast(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {}); // popup may be closed; that's fine
}

function friendlyError(err, url) {
  const m = String(err?.message || err);
  if (/file:/.test(url || '') && /Cannot access|permission/i.test(m)) {
    return 'To capture local files, enable "Allow access to file URLs" for ScrollShot in chrome://extensions.';
  }
  if (/Cannot access|cannot be scripted|extensions gallery/i.test(m)) {
    return "Chrome doesn't allow extensions to capture this page.";
  }
  if (/activeTab|permission/i.test(m)) {
    return 'Permission expired — click the ScrollShot icon (or use the shortcut) again on this tab.';
  }
  return m;
}

/**
 * Scroll through the page, capturing one screenshot per viewport, then hand the frames
 * to viewer.html for stitching.
 * @param {number} tabId
 * @param {'full'|'visible'} mode
 */
export async function startCapture(tabId, mode = 'full') {
  if (busy) throw new Error('A capture is already in progress.');
  busy = true;
  let tab;
  let prepared = false;
  try {
    tab = await chrome.tabs.get(tabId);
    if (RESTRICTED.some((re) => re.test(tab.url || ''))) {
      throw new Error("Chrome doesn't allow extensions to capture this page.");
    }
    pruneJobs(3).catch(() => {});

    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    const info = await call(tabId, 'prepare', mode);
    prepared = true;

    const frames = [];
    if (info.kind === 'visible') {
      frames.push({ y: 0, blob: await captureFrame(tab.windowId) });
    } else {
      const step = Math.max(1, Math.floor(info.clip.height));
      let target = 0;
      for (let i = 0; i < MAX_FRAMES; i++) {
        const pos = await call(tabId, 'scrollTo', { y: target, index: i });

        const current = await chrome.tabs.get(tabId);
        if (!current.active) throw new Error('Capture stopped because you switched tabs.');

        frames.push({ y: pos.y, blob: await captureFrame(tab.windowId) });

        const total = Math.min(pos.scrollHeight, MAX_CAPTURE_HEIGHT);
        const pct = Math.min(99, Math.round(((pos.y + step) / total) * 100));
        setBadge(`${pct}%`);
        broadcast({ type: 'progress', pct });

        const clamped = i > 0 && pos.y < target - 0.5; // browser couldn't scroll as far as asked
        const hitCap = pos.y + step >= MAX_CAPTURE_HEIGHT - 0.5;
        if (pos.atEnd || clamped || hitCap) {
          info.truncated = hitCap && !pos.atEnd && !clamped;
          break;
        }
        if (i === MAX_FRAMES - 1) info.truncated = true;
        // Aim the final frame so it ends exactly at the cap (the viewer de-duplicates overlap).
        target = Math.min(pos.y + step, MAX_CAPTURE_HEIGHT - step);
      }
    }

    await call(tabId, 'restore').catch(() => {});
    prepared = false;

    const id = crypto.randomUUID();
    await putJob(id, {
      created: Date.now(),
      title: info.title,
      url: info.url,
      innerWidth: info.innerWidth,
      clip: info.clip,
      kind: info.kind,
      truncated: !!info.truncated,
      maxHeight: MAX_CAPTURE_HEIGHT,
      frames,
    });
    setBadge('');
    await chrome.tabs.create({
      url: chrome.runtime.getURL(`viewer.html?job=${id}`),
      index: tab.index + 1,
      openerTabId: tab.id,
    });
    return { ok: true, id };
  } catch (err) {
    if (prepared) await call(tabId, 'restore').catch(() => {});
    setBadge('ERR', '#dc2626');
    setTimeout(() => setBadge(''), 4000);
    throw new Error(friendlyError(err, tab?.url));
  } finally {
    busy = false;
  }
}

// Exposed for automated tests (see test/e2e.mjs); harmless otherwise.
globalThis.startCapture = startCapture;

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'start-capture') return;
  startCapture(msg.tabId, msg.mode).then(
    (r) => sendResponse(r),
    (e) => sendResponse({ ok: false, error: e.message }),
  );
  return true; // async response
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (!tab?.id) return;
  const mode = command === 'capture-visible' ? 'visible' : 'full';
  startCapture(tab.id, mode).catch((e) => {
    chrome.action.setTitle({ title: `ScrollShot — ${e.message}` }).catch(() => {});
    setTimeout(() => chrome.action.setTitle({ title: 'ScrollShot' }).catch(() => {}), 8000);
  });
});
