// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusWithoutScrolling, overflowOf, readSurface, scrollSurfaceOf, showsMoreBelow } from '../../src/questions/scroll-surface.js';

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

/** A scroll container with the geometry and computed overflow a browser would report. */
function container(overflow: 'auto' | 'scroll' | 'visible', clientHeight: number, scrollHeight: number): HTMLElement {
  const element = document.createElement('div');
  element.style.overflowY = overflow;
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: clientHeight });
  Object.defineProperty(element, 'scrollHeight', { configurable: true, value: scrollHeight });
  Object.defineProperty(element, 'scrollTop', { configurable: true, writable: true, value: 0 });
  return element;
}
function place(element: HTMLElement, top: number, bottom: number): HTMLElement {
  element.getBoundingClientRect = () => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
  return element;
}

/** A strip whose body is the docked scroller: the body overflows and the strip does not. */
function dockedStrip(bodyOverflow: number): { strip: HTMLElement; body: HTMLElement; heading: HTMLElement } {
  const strip = container('visible', 300, 300);
  const body = container('auto', 200, 200 + bodyOverflow);
  const heading = place(document.createElement('div'), 260, 280);
  heading.className = 'kq-question';
  body.className = 'kq-scroll';
  body.append(heading);
  strip.append(body);
  document.body.append(strip);
  return { strip, body, heading };
}

describe('the surface a question body scrolls on', () => {
  it('reports the body as the scroller when the dock bounds it', () => {
    const { strip, body } = dockedStrip(140);
    const surface = scrollSurfaceOf(strip);
    expect(surface?.element).toBe(body);
    expect(surface?.body).toBe(body);
    expect(readSurface(surface)).toEqual({ overflowing: true, remaining: 140, questionBelow: true, bodyScrolls: true, docked: true, readable: true });
  });

  it('reports the strip as the scroller when the compact fallback lets it scroll as a whole', () => {
    // The tight, overlay, and launcher presentations leave the body at its natural height
    // and bound the strip instead, so the strip is what the keyboard must reach.
    const strip = container('auto', 220, 420);
    const body = container('visible', 400, 400);
    body.className = 'kq-scroll';
    strip.append(body);
    document.body.append(strip);
    const surface = scrollSurfaceOf(strip);
    expect(surface?.element).toBe(strip);
    expect(readSurface(surface).bodyScrolls).toBe(false);
  });

  it('reports a strip presented in a seat fallback as not docked', () => {
    // The overlay and launcher panels are the seat's fallback presentations, and the cue
    // belongs to the ordinary dock: the body scrolls there, but nothing prompts.
    const panel = document.createElement('div');
    panel.setAttribute('data-kb-dock-panel', '');
    const strip = container('visible', 200, 200);
    const body = container('auto', 200, 400);
    body.className = 'kq-scroll';
    strip.append(body);
    panel.append(strip);
    document.body.append(panel);
    const reading = readSurface(scrollSurfaceOf(strip));
    expect(reading.bodyScrolls).toBe(true);
    expect(reading.docked).toBe(false);
    expect(showsMoreBelow(reading, false)).toBe(false);
  });

  it('reports the panel below the header as the fallback scroller', () => {
    // The tight and overlay fallbacks bound the strip and let the panel scroll, so the
    // surface sits after the header in forward order.
    const strip = container('visible', 200, 200);
    const panel = container('auto', 160, 400);
    const body = container('visible', 400, 400);
    body.className = 'kq-scroll';
    panel.className = 'kq-panel';
    panel.append(body);
    strip.append(panel);
    document.body.append(strip);
    const surface = scrollSurfaceOf(strip);
    expect(surface?.element).toBe(panel);
    const reading = readSurface(surface);
    expect(reading.bodyScrolls).toBe(false);
    expect(reading.overflowing).toBe(true);
    expect(reading.remaining).toBe(240);
  });

  it('marks a body too shallow to read beside the cue', () => {
    const { strip, body } = dockedStrip(140);
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 16 });
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 400 });
    const reading = readSurface(scrollSurfaceOf(strip));
    expect(reading.readable).toBe(false);
    expect(showsMoreBelow(reading, false)).toBe(false);
  });

  it('uses the strip only when nothing inside it scrolls', () => {
    const strip = container('auto', 220, 420);
    const body = container('visible', 400, 400);
    body.className = 'kq-scroll';
    strip.append(body);
    document.body.append(strip);
    expect(scrollSurfaceOf(strip)?.element).toBe(strip);
  });

  it('prefers the body when both it and the strip can scroll', () => {
    const strip = container('auto', 220, 420);
    const body = container('auto', 200, 400);
    body.className = 'kq-scroll';
    strip.append(body);
    document.body.append(strip);
    expect(scrollSurfaceOf(strip)?.element).toBe(body);
  });

  it('adds no surface at all while the content fits', () => {
    const { strip } = dockedStrip(0);
    expect(scrollSurfaceOf(strip)).toBeUndefined();
    expect(scrollSurfaceOf(null)).toBeUndefined();
    expect(readSurface(undefined)).toEqual({ overflowing: false, remaining: 0, questionBelow: false, bodyScrolls: false, docked: false, readable: false });
  });

  it('measures the room left below the current scroll position', () => {
    const { strip, body } = dockedStrip(140);
    body.scrollTop = 100;
    expect(readSurface(scrollSurfaceOf(strip)).remaining).toBe(40);
    body.scrollTop = 140;
    expect(readSurface(scrollSurfaceOf(strip)).remaining).toBe(0);
  });

  it('counts the question as below only while its whole heading is out of the visible body', () => {
    const { strip, body } = dockedStrip(140);
    const heading = body.querySelector('.kq-question')!;
    // The body's visible bottom sits at 200; the heading starts below it.
    place(body, 0, 200);
    place(heading as HTMLElement, 205, 225);
    expect(readSurface(scrollSurfaceOf(strip)).questionBelow).toBe(true);
    place(heading as HTMLElement, 190, 210);
    expect(readSurface(scrollSurfaceOf(strip)).questionBelow).toBe(false);
  });

  it('ignores an element that is not a scroll container', () => {
    expect(overflowOf(container('visible', 100, 900))).toBe(0);
  });
});

describe('the More below cue', () => {
  const reading = { overflowing: true, remaining: 60, questionBelow: true, bodyScrolls: true, docked: true, readable: true };

  it('shows while the docked body has the question below it and room left', () => {
    expect(showsMoreBelow(reading, false)).toBe(true);
  });

  it('hides at the end, once the question enters view, and on Additional Notes', () => {
    expect(showsMoreBelow({ ...reading, remaining: 0 }, false)).toBe(false);
    expect(showsMoreBelow({ ...reading, questionBelow: false }, false)).toBe(false);
    expect(showsMoreBelow(reading, true)).toBe(false);
  });

  it('never shows in a compact or overlay presentation', () => {
    expect(showsMoreBelow({ ...reading, bodyScrolls: false }, false)).toBe(false);
    expect(showsMoreBelow({ ...reading, docked: false }, false)).toBe(false);
    expect(showsMoreBelow({ overflowing: false, remaining: 0, questionBelow: false, bodyScrolls: false, docked: false, readable: false }, false)).toBe(false);
  });
});

describe('navigating to an overflowing page', () => {
  it('focuses the surface without moving any ancestor', () => {
    const element = document.createElement('div');
    document.body.append(element);
    const focus = vi.spyOn(element, 'focus');
    focusWithoutScrolling(element);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});