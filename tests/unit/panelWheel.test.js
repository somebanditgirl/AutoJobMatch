/**
 * Tests for the in-page panel's own mouse-wheel scrolling (lib/panelWheel.js).
 * happy-dom does no layout, so each scroller gets explicit sizes.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';

let JMPanelWheel;
beforeAll(async () => {
  await import('../../lib/panelWheel.js');
  ({ JMPanelWheel } = globalThis);
});

function sized(el, { scrollHeight, clientHeight, scrollTop = 0, overflowY = 'auto' }) {
  el.style.overflowY = overflowY;
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight });
  el.scrollTop = scrollTop;
  // happy-dom clamps scrollTop to 0 without layout; keep a real value.
  let top = scrollTop;
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v) => { top = Math.max(0, Math.min(v, scrollHeight - clientHeight)); },
  });
  return el;
}

function wheel(target, init) {
  const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, ...init });
  // happy-dom's WheelEvent drops modifier keys from the init dict.
  if (init.ctrlKey) Object.defineProperty(e, 'ctrlKey', { value: true });
  target.dispatchEvent(e);
  return e;
}

describe('wheelDeltaY', () => {
  it('converts lines and pages to pixels', () => {
    expect(JMPanelWheel.wheelDeltaY({ deltaY: 100, deltaMode: 0 }, 800)).toBe(100);
    expect(JMPanelWheel.wheelDeltaY({ deltaY: 3, deltaMode: 1 }, 800)).toBe(48);
    expect(JMPanelWheel.wheelDeltaY({ deltaY: -1, deltaMode: 2 }, 800)).toBe(-800);
    expect(JMPanelWheel.wheelDeltaY({ deltaY: undefined, deltaMode: 0 }, 800)).toBe(0);
  });
});

describe('panel wheel handling', () => {
  let panel, body, list, item, pageListener, pageEvents;

  beforeEach(() => {
    document.body.innerHTML = '';
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'closed' });
    panel = document.createElement('div');
    panel.style.overflowY = 'hidden';
    body = sized(document.createElement('div'), { scrollHeight: 2000, clientHeight: 600 });
    list = sized(document.createElement('div'), { scrollHeight: 500, clientHeight: 240 });
    item = document.createElement('span');
    list.appendChild(item);
    body.appendChild(list);
    panel.appendChild(body);
    root.appendChild(panel);
    JMPanelWheel.attach(panel);

    pageEvents = 0;
    pageListener = () => { pageEvents++; };
    window.addEventListener('wheel', pageListener);
    return () => window.removeEventListener('wheel', pageListener);
  });

  it('scrolls the panel body and keeps the event from the page', () => {
    const e = wheel(body, { deltaY: 150 });
    expect(body.scrollTop).toBe(150);
    expect(e.defaultPrevented).toBe(true);
    expect(pageEvents).toBe(0);
  });

  it('scrolls even when the page already cancelled the event', () => {
    const cancel = (ev) => ev.preventDefault();
    document.addEventListener('wheel', cancel, { capture: true });
    try {
      wheel(body, { deltaY: 200 });
      expect(body.scrollTop).toBe(200);
    } finally {
      document.removeEventListener('wheel', cancel, { capture: true });
    }
  });

  it('scrolls the innermost scroller first, then the body once it hits the end', () => {
    wheel(item, { deltaY: 200 });
    expect([list.scrollTop, body.scrollTop]).toEqual([200, 0]);
    wheel(item, { deltaY: 200 });
    expect(list.scrollTop).toBe(260); // clamped at its end
    wheel(item, { deltaY: 200 });
    expect([list.scrollTop, body.scrollTop]).toEqual([260, 200]);
  });

  it('scrolls back up and stops at the top without leaking to the page', () => {
    body.scrollTop = 100;
    wheel(body, { deltaY: -300 });
    expect(body.scrollTop).toBe(0);
    const e = wheel(body, { deltaY: -300 });
    expect(body.scrollTop).toBe(0);
    expect(e.defaultPrevented).toBe(true);
    expect(pageEvents).toBe(0);
  });

  it('handles line-mode wheels (Firefox-style mice, some Windows drivers)', () => {
    wheel(body, { deltaY: 3, deltaMode: 1 });
    expect(body.scrollTop).toBe(48);
  });

  it('skips elements that overflow but are not scroll containers', () => {
    sized(list, { scrollHeight: 500, clientHeight: 240, overflowY: 'visible' });
    wheel(item, { deltaY: 100 });
    expect([list.scrollTop, body.scrollTop]).toEqual([0, 100]);
  });

  it('leaves ctrl+wheel (zoom) alone', () => {
    const e = wheel(body, { deltaY: 100, ctrlKey: true });
    expect(body.scrollTop).toBe(0);
    expect(e.defaultPrevented).toBe(false);
    expect(pageEvents).toBe(1);
  });

  it('attaches only once', () => {
    JMPanelWheel.attach(panel);
    wheel(body, { deltaY: 100 });
    expect(body.scrollTop).toBe(100);
  });
});
