const $ = (id) => document.getElementById(id);
const statusEl = $('status');

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

function setBusy(busy) {
  $('full').disabled = busy;
  $('visible').disabled = busy;
  $('progress').hidden = !busy;
  if (!busy) $('bar').style.width = '0';
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'progress') {
    $('bar').style.width = `${msg.pct}%`;
    setStatus(`Capturing… ${msg.pct}%`);
  }
});

async function capture(mode) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  setBusy(true);
  setStatus(mode === 'full' ? 'Capturing…' : 'Capturing visible area…');
  const res = await chrome.runtime.sendMessage({ type: 'start-capture', tabId: tab.id, mode });
  if (res?.ok) {
    window.close();
  } else {
    setBusy(false);
    setStatus(res?.error || 'Capture failed.', true);
  }
}

$('full').addEventListener('click', () => capture('full'));
$('visible').addEventListener('click', () => capture('visible'));
$('shortcuts').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

chrome.commands.getAll().then((cmds) => {
  for (const c of cmds) {
    if (c.name === 'capture-full') $('full-key').textContent = c.shortcut;
    if (c.name === 'capture-visible') $('visible-key').textContent = c.shortcut;
  }
});
