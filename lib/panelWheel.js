/**
 * Mouse-wheel scrolling for the in-page panel.
 *
 * Many job sites (and the SPA shells around ATS forms) cancel `wheel` events
 * on the window or document to drive their own scrolling. A cancelled wheel
 * event never scrolls anything, including our panel, even though the panel
 * lives in its own shadow root. So the panel scrolls itself: on each wheel
 * event over it, find the innermost element under the pointer that can still
 * scroll in that direction, scroll it, and stop the event there so the page
 * underneath doesn't scroll either.
 *
 * A page listener that calls stopPropagation() in the capture phase before
 * the event reaches the panel can't be defended against from here.
 *
 * Loaded as a content script before content.js. It hangs the API on
 * globalThis, so content.js can use it and tests can import this file and
 * read globalThis.JMPanelWheel.
 */
(function () {
  'use strict';

  const LINE_PX = 16;
  const SCROLLABLE = new Set(['auto', 'scroll', 'overlay']);

  /** Vertical wheel distance in CSS pixels, whatever the event's deltaMode. */
  function wheelDeltaY(e, pageHeight) {
    const dy = Number(e.deltaY) || 0;
    if (e.deltaMode === 1) return dy * LINE_PX; // DOM_DELTA_LINE
    if (e.deltaMode === 2) return dy * (pageHeight || 0); // DOM_DELTA_PAGE
    return dy;
  }

  /** True if `el` has a vertical scrollbar and can move further by `dy`. */
  function canScrollY(el, dy) {
    if (!el || el.nodeType !== 1 || !dy) return false;
    const view = el.ownerDocument && el.ownerDocument.defaultView;
    const style = view ? view.getComputedStyle(el) : null;
    if (!style || !SCROLLABLE.has(style.overflowY)) return false;
    const max = el.scrollHeight - el.clientHeight;
    if (max <= 1) return false;
    return dy < 0 ? el.scrollTop > 0 : el.scrollTop < max - 1;
  }

  /**
   * The innermost element on the event path, from the target up to and
   * including `panel`, that can scroll by `dy`. Null when none can (for
   * example, the panel is already at the end).
   */
  function findScrollTarget(path, panel, dy) {
    for (const node of path) {
      if (canScrollY(node, dy)) return node;
      if (node === panel) break;
    }
    return null;
  }

  function onWheel(e) {
    // Ctrl+wheel and trackpad pinch are browser zoom: leave them alone.
    if (e.ctrlKey) return;
    const panel = e.currentTarget;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const dy = wheelDeltaY(e, panel.clientHeight);
    const target = findScrollTarget(path, panel, dy);
    if (target) target.scrollTop += dy;
    // Always swallow the event, even at the end of the panel's scroll range,
    // so the page underneath never scrolls while the pointer is over the panel.
    e.preventDefault();
    e.stopPropagation();
  }

  /** Make `panel` scroll with the mouse wheel. Safe to call more than once. */
  function attach(panel) {
    if (!panel || panel.__jmWheelAttached) return;
    panel.__jmWheelAttached = true;
    panel.addEventListener('wheel', onWheel, { passive: false });
  }

  globalThis.JMPanelWheel = { wheelDeltaY, canScrollY, findScrollTarget, onWheel, attach };
})();
