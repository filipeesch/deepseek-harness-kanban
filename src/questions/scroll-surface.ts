/**
 * Which element carries a question's overflow, and what the person can see of it.
 *
 * The strip keeps one native scrolling surface. In the normal dock the seat bounds the
 * panel and the body scrolls; when the seat is tight, presented above the conversation,
 * or stacked as launchers, the strip itself scrolls as a whole. This module reads the
 * element that actually overflows from the DOM the person is looking at, so the strip
 * adds its tab stop and its **More below** cue from real overflow rather than from the
 * length of the explanation.
 *
 * Everything here is a DOM read. The height policy stays in `seat-budget` and the seat
 * in `dock-seat`; no second cap and no parallel allocator is introduced.
 */

/** One surface that scrolls, with the body and heading the cue compares. */
export interface ScrollSurface {
  /** The element that overflows and therefore receives the keyboard focus. */
  readonly element: HTMLElement;
  /** The question body, present in every presentation. */
  readonly body: HTMLElement | null;
  /** The rendered question heading, which the cue looks for below the body. */
  readonly heading: HTMLElement | null;
  /** Whether the strip sits in the ordinary composer seat, not a tight, overlay, or launcher fallback. */
  readonly docked: boolean;
}

/** What one surface currently shows. */
export interface SurfaceReading {
  /** The surface scrolls, so it needs a tab stop and a visible focus treatment. */
  readonly overflowing: boolean;
  /** How many pixels still scroll below the current position. */
  readonly remaining: number;
  /** The whole question heading sits below the visible part of the body. */
  readonly questionBelow: boolean;
  /** The body is the element that scrolls. */
  readonly bodyScrolls: boolean;
  /** The strip is docked in the ordinary composer seat. */
  readonly docked: boolean;
  /** The body keeps a readable line beside the cue, so the cue cannot eat its window. */
  readonly readable: boolean;
}

/** The cue's own height, in pixels. */
export const CUE_HEIGHT = 23;
/** The body height that keeps one readable line beside the cue. */
export const READABLE_BODY = CUE_HEIGHT + 18;

const NOTHING: SurfaceReading = Object.freeze({ overflowing: false, remaining: 0, questionBelow: false, bodyScrolls: false, docked: false, readable: false });

/** The seat's fallback presentations: tight, portaled overlay, and compact launcher. */
const FALLBACK_ATTRIBUTES = '[data-kb-dock-tight],[data-kb-dock-panel],[data-kb-dock-launcher]';

/** The overflow a native scroll container currently carries, or zero when it is not one. */
export function overflowOf(element: HTMLElement): number {
  const overflow = getComputedStyle(element).overflowY;
  if (overflow !== 'auto' && overflow !== 'scroll') return 0;
  return Math.max(0, element.scrollHeight - element.clientHeight);
}

/**
 * The element that scrolls this strip right now.
 *
 * The strip keeps `overflow: hidden` in the normal dock, where the seat bounds the panel
 * and the body scrolls. The tight, overlay, and launcher presentations turn the strip
 * itself into the fallback scroller, so a strip that scrolls wins: it is the one surface
 * of that presentation and focusing it reaches the whole body. A strip whose content
 * fits reports no surface at all, so it never adds a tab stop.
 */
export function scrollSurfaceOf(strip: HTMLElement | null): ScrollSurface | undefined {
  if (strip === null) return undefined;
  const body = strip.querySelector<HTMLElement>('.kq-scroll');
  const panel = strip.querySelector<HTMLElement>('.kq-panel');
  const heading = strip.querySelector<HTMLElement>('.kq-question');
  const docked = strip.closest(FALLBACK_ATTRIBUTES) === null;
  // The tight and overlay fallbacks scroll the panel below the header, which keeps the
  // header in place and puts the surface after it in forward tab order.
  if (panel !== null && overflowOf(panel) > 0) return { element: panel, body, heading, docked };
  if (body !== null && overflowOf(body) > 0) return { element: body, body, heading, docked };
  if (overflowOf(strip) > 0) return { element: strip, body, heading, docked };
  return undefined;
}

/** Read where the surface sits: its overflow, the room left, and whether the question is in view. */
export function readSurface(surface: ScrollSurface | undefined): SurfaceReading {
  if (surface === undefined) return NOTHING;
  const element = surface.element;
  const remaining = Math.max(0, element.scrollHeight - element.scrollTop - element.clientHeight);
  const bodyScrolls = surface.body === element;
  const questionBelow = bodyScrolls && surface.body !== null && surface.heading !== null
    && surface.heading.getBoundingClientRect().top >= surface.body.getBoundingClientRect().bottom - 1;
  const readable = surface.body !== null && surface.body.clientHeight >= READABLE_BODY;
  return { overflowing: true, remaining, questionBelow, bodyScrolls, docked: surface.docked, readable };
}

/**
 * Whether the ordinary docked body shows the **More below** cue.
 *
 * The cue belongs to the bounded body of the normal dock only: the tight, overlay, and
 * launcher fallbacks present the strip as a whole, and Additional Notes carries no
 * explanation to look for.
 */
export function showsMoreBelow(reading: SurfaceReading, notes: boolean): boolean {
  return reading.docked && reading.bodyScrolls && reading.overflowing && !notes && reading.questionBelow && reading.readable && reading.remaining > 1;
}

/** Focus one surface without moving any ancestor: the surrounding conversation must stay put. */
export function focusWithoutScrolling(element: HTMLElement): void {
  try { element.focus({ preventScroll: true }); }
  catch { element.focus(); }
}
