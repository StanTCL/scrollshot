# ScrollShot — full-page screenshot extension

A Chrome / Edge / Brave (Manifest V3) extension that captures an entire web page as one tall
image by scrolling through it, screenshotting each screen, and stitching the result.

## Install (unpacked)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and pick this folder.
4. Optional: pin ScrollShot to the toolbar.

## Use

- Click the toolbar icon → **Capture entire page** or **Capture visible area**, or
- press **Alt+Shift+S** (change at `chrome://extensions/shortcuts`; "visible area" can be bound there too).

Keep the tab in front while it scrolls (a ~5,000px page takes about 4–5 seconds; Chrome limits
screenshots to 2 per second). A viewer tab opens with **Download PNG**, **Download JPG** and
**Copy**. Click the image to switch between fit-to-width and actual size.

## What it handles

| Situation | Behaviour |
|---|---|
| Fixed headers, chat bubbles, cookie bars | Shown once (in the first screen), hidden for the rest so they don't repeat |
| `position: sticky` elements | Shown once, at their natural place in the layout |
| App-style pages (Gmail, Notion, dashboards) where the window doesn't scroll but a panel does | Detects the largest scrolling panel and captures that panel's full contents |
| Retina / HiDPI screens and browser zoom | Output is at full device resolution |
| Very tall pages | Stopped at 30,000 CSS px (protects against infinite scroll); images too tall for one canvas are split into parts |
| Smooth-scroll CSS | Temporarily disabled so frames line up exactly |
| Your page state | Scroll position and every style changed during capture are restored afterwards |
| `chrome://`, Web Store, other restricted pages | Clear error message (Chrome forbids capturing these) |

## Permissions

Only `activeTab` and `scripting`: the extension can touch a page **only** when you click its icon
or press its shortcut on that tab. No host permissions, no network access, nothing is uploaded —
captures stay in the extension's local IndexedDB (only the 3 most recent are kept).

To capture local `file://` pages, enable **Allow access to file URLs** on the extension's details page.

## Known limitations

- Captures the visible width only (no horizontal-overflow stitching).
- Content that changes on every scroll (parallax, scroll-triggered animations, videos) may show
  visible seams — inherent to scroll-and-stitch capture.
- Cross-origin iframes are captured as they appear on screen, but their own inner scrolling isn't followed.
- Lazy-loaded images get ~150ms per screen to load; very slow images may still be blank.

## Files

| File | Role |
|---|---|
| `manifest.json` | Extension manifest (MV3) |
| `background.js` | Service worker: drives the scroll→capture loop, rate-limits captures, stores frames |
| `content.js` | Injected on demand: finds the scroll target, hides fixed / un-sticks sticky elements, scrolls, restores |
| `viewer.html/js/css` | Stitches frames on canvas (de-duplicating overlap), splits oversized output, download/copy |
| `popup.html/js/css` | Toolbar popup with progress and errors |
| `lib/db.js` | IndexedDB hand-off between the service worker and the viewer |
| `test/e2e.mjs` | End-to-end test in real Chromium with pixel-level checks of the stitched output |

## Tests

```bash
node test/e2e.mjs          # 1x display
DPR=2 node test/e2e.mjs    # simulated Retina display
```

The test loads the extension into headless Chromium (via Playwright), captures fixture pages
(fixed header + sticky element, inner-scroll app layout, a scroll panel inside a fixed shell,
short page, visible-area mode, 40,000px page, restricted page) and verifies exact pixel rows:
no gaps or duplicated rows at seams, header/sticky appear exactly once, and page state is restored.
