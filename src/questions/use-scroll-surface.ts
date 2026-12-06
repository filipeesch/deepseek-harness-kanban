import { useEffect, useState, type RefObject } from 'react';
import { readSurface, scrollSurfaceOf, showsMoreBelow } from './scroll-surface.js';

/**
 * What the active scroll element is right now, kept current while the person reads.
 *
 * The scrolling node changes with the presentation and with the disclosure state: the
 * body in the ordinary dock, the panel below the header in the tight and overlay
 * fallbacks, and no node at all while the strip is collapsed. Geometry also changes
 * without a new page — the seat re-budgets, the composer grows, the explanation
 * re-renders, the chat resizes — so the reading is re-taken whenever a node appears,
 * disappears, resizes, or scrolls. A reading that did not change never re-renders the
 * form.
 */
export interface OverflowView {
  /** The body overflows: it gets the tab stop, the accessible name, and the focus ring. */
  readonly body: boolean;
  /** The panel below the header overflows: it gets the tab stop and the focus ring. */
  readonly panel: boolean;
  /** The question is still entirely below the visible body, with room left to scroll. */
  readonly moreBelow: boolean;
}

const FIT: OverflowView = Object.freeze({ body: false, panel: false, moreBelow: false });

function sameView(left: OverflowView, right: OverflowView): boolean {
  return left.body === right.body && left.panel === right.panel && left.moreBelow === right.moreBelow;
}
function scheduleFrame(callback: () => void): number {
  return typeof requestAnimationFrame === 'function' ? requestAnimationFrame(callback) : window.setTimeout(callback, 0) as unknown as number;
}
function cancelFrame(handle: number): void {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
  else window.clearTimeout(handle);
}

/**
 * Track the scrolling surface of one strip.
 * @param stripRef - the strip root that holds the header, panel, and body.
 * @param options.notes - whether the active slide is Additional Notes, which owns no cue.
 * @param options.slideKey - the active slide identity, so a new page is measured at once.
 */
export function useScrollSurface(stripRef: RefObject<HTMLElement | null>, options: { readonly notes?: boolean; readonly slideKey?: string } = {}): OverflowView {
  const notes = options.notes === true;
  const slideKey = options.slideKey ?? '';
  const [view, setView] = useState<OverflowView>(FIT);
  useEffect(() => {
    const strip = stripRef.current;
    if (strip === null) return undefined;
    let frame = 0;
    const read = (): OverflowView => {
      const surface = scrollSurfaceOf(strip);
      const reading = readSurface(surface);
      return {
        body: surface !== undefined && reading.bodyScrolls,
        panel: surface !== undefined && !reading.bodyScrolls,
        moreBelow: showsMoreBelow(reading, notes),
      };
    };
    const apply = (): void => {
      frame = 0;
      const next = read();
      setView(previous => sameView(previous, next) ? previous : next);
    };
    const schedule = (): void => {
      if (frame !== 0) return;
      frame = scheduleFrame(apply);
    };
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
    const watched = new Set<Element>();
    /**
     * Bind the observation to the nodes that exist now. Collapsing keeps the strip mounted
     * and detaches the body; expanding a round that started collapsed, or replacing a
     * slide's markup, creates new nodes. Re-running this on every DOM change keeps the
     * reading tied to the nodes the person is actually looking at.
     */
    const bind = (): void => {
      const body = strip.querySelector('.kq-scroll');
      const nodes: (Element | null)[] = [strip, strip.querySelector('.kq-panel'), body, strip.querySelector('.kq-footer')];
      if (body !== null) for (const child of Array.from(body.children)) nodes.push(child);
      const current = new Set<Element>();
      for (const node of nodes) {
        if (node === null) continue;
        current.add(node);
        if (!watched.has(node)) { watched.add(node); observer?.observe(node); }
      }
      for (const node of [...watched]) {
        if (current.has(node)) continue;
        watched.delete(node);
        observer?.unobserve(node);
      }
      apply();
    };
    // Scroll events do not bubble, but they do reach an ancestor's capture listener, so one
    // listener on the strip follows whichever node is scrolling.
    strip.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
    const mutations = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(bind);
    mutations?.observe(strip, { childList: true, subtree: true });
    bind();
    return () => {
      cancelFrame(frame);
      observer?.disconnect();
      mutations?.disconnect();
      strip.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    };
  }, [stripRef, notes, slideKey]);
  return view;
}
