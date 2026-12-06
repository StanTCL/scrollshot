// Injected on demand into the page being captured. Exposes window.__scrollshot,
// which the service worker drives step by step via chrome.scripting.executeScript.
// Everything it changes on the page is recorded and undone in restore().
(() => {
  const SETTLE_MS = 150; // let lazy images, scroll handlers and transitions catch up

  let state = null;

  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function setStyle(el, prop, value) {
    state.saved.push([el, prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
    el.style.setProperty(prop, value, 'important');
  }

  /** The element that acts as the viewport for clientWidth/Height (quirks mode uses <body>). */
  function viewportEl() {
    return document.compatMode === 'BackCompat' && document.body ? document.body : document.documentElement;
  }

  function windowCanScroll() {
    const se = document.scrollingElement || document.documentElement;
    if (se.scrollHeight <= viewportEl().clientHeight + 1) return false;
    // <body>'s overflow propagates to the viewport when <html>'s is "visible".
    const htmlOv = getComputedStyle(document.documentElement).overflowY;
    const vpOv = htmlOv === 'visible' && document.body ? getComputedStyle(document.body).overflowY : htmlOv;
    return vpOv !== 'hidden' && vpOv !== 'clip';
  }

  /** For app-style pages (window doesn't scroll), find the biggest visible scrolling panel. */
  function findInnerScroller() {
    let best = null;
    let bestArea = 0;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (const el of document.querySelectorAll('body *')) {
      if (el.scrollHeight <= el.clientHeight + 1 || el.clientHeight < 50) continue;
      const ov = getComputedStyle(el).overflowY;
      if (ov !== 'auto' && ov !== 'scroll' && ov !== 'overlay') continue;
      const r = el.getBoundingClientRect();
      const w = Math.min(r.right, vw) - Math.max(r.left, 0);
      const h = Math.min(r.bottom, vh) - Math.max(r.top, 0);
      if (w <= 0 || h <= 0) continue;
      if (w * h > bestArea) { bestArea = w * h; best = el; }
    }
    return best;
  }

  /** Visible region (CSS px, viewport-relative) of the scrolling target, excluding borders and scrollbars. */
  function clipRect() {
    const vp = viewportEl();
    const full = { x: 0, y: 0, width: vp.clientWidth, height: vp.clientHeight };
    if (!state.scroller) return full;
    const el = state.scroller;
    const r = el.getBoundingClientRect();
    const x0 = Math.max(r.left + el.clientLeft, 0);
    const y0 = Math.max(r.top + el.clientTop, 0);
    const x1 = Math.min(r.left + el.clientLeft + el.clientWidth, full.width);
    const y1 = Math.min(r.top + el.clientTop + el.clientHeight, full.height);
    return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
  }

  function position() {
    if (state.scroller) {
      const el = state.scroller;
      return { y: el.scrollTop, scrollHeight: el.scrollHeight, atEnd: el.scrollTop + el.clientHeight >= el.scrollHeight - 1 };
    }
    const se = document.scrollingElement || document.documentElement;
    const vh = viewportEl().clientHeight;
    return { y: window.scrollY, scrollHeight: se.scrollHeight, atEnd: window.scrollY + vh >= se.scrollHeight - 1 };
  }

  /** Sticky elements are made to scroll normally so they show up once, where they sit in the layout. */
  function unstick() {
    for (const el of document.querySelectorAll('body *')) {
      if (getComputedStyle(el).position !== 'sticky') continue;
      setStyle(el, 'position', 'relative');
      for (const side of ['top', 'bottom', 'left', 'right']) setStyle(el, side, 'auto');
    }
  }

  /**
   * After the first frame, hide position:fixed overlays (headers, chat bubbles, cookie bars)
   * so they don't repeat down the stitched image. Re-scanned every frame because many sites
   * only add their fixed header once you've scrolled.
   */
  function hideFixed() {
    for (const el of document.querySelectorAll('body *')) {
      if (state.hidden.has(el)) continue;
      if (getComputedStyle(el).position !== 'fixed') continue;
      if (state.scroller && el.contains(state.scroller)) continue; // never hide the panel we're capturing
      state.hidden.add(el);
      setStyle(el, 'opacity', '0'); // opacity (unlike visibility) can't be overridden by descendants
    }
  }

  function scrollTarget(y) {
    if (state.scroller) state.scroller.scrollTo({ top: y, behavior: 'instant' });
    else window.scrollTo({ top: y, left: window.scrollX, behavior: 'instant' });
  }

  window.__scrollshot = {
    prepare(mode) {
      if (state) window.__scrollshot.restore();
      state = { saved: [], hidden: new Set(), scroller: null, mode };
      const base = {
        title: document.title,
        url: location.href,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
      };
      if (mode === 'visible') {
        return { ...base, kind: 'visible', clip: clipRect() };
      }
      if (!windowCanScroll()) state.scroller = findInnerScroller();
      state.restoreScroll = state.scroller
        ? { el: state.scroller, top: state.scroller.scrollTop }
        : { x: window.scrollX, y: window.scrollY };

      setStyle(document.documentElement, 'scroll-behavior', 'auto');
      if (state.scroller) setStyle(state.scroller, 'scroll-behavior', 'auto');
      unstick();
      const kind = state.scroller ? 'element' : windowCanScroll() ? 'window' : 'visible';
      return { ...base, kind, clip: clipRect() };
    },

    async scrollTo({ y, index }) {
      if (!state) throw new Error('Capture was not prepared');
      scrollTarget(y);
      if (index > 0) hideFixed();
      await nextFrame();
      await nextFrame();
      await sleep(SETTLE_MS);
      return position();
    },

    restore() {
      if (!state) return;
      for (const [el, prop, value, priority] of state.saved.reverse()) {
        if (value) el.style.setProperty(prop, value, priority);
        else el.style.removeProperty(prop);
      }
      const rs = state.restoreScroll;
      if (rs?.el) rs.el.scrollTo({ top: rs.top, behavior: 'instant' });
      else if (rs) window.scrollTo({ top: rs.y, left: rs.x, behavior: 'instant' });
      state = null;
    },
  };
})();
