import { expect, type Page } from '@playwright/test';

/** Resolve the colors the plugin actually renders, including host color() values. */
async function channels(page: Page, value: string): Promise<[number, number, number]> {
  return page.evaluate((input: string) => {
    const srgb = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\)/.exec(input);
    if (srgb !== null) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255] as [number, number, number];
    const match = /rgba?\(([^)]+)\)/.exec(input);
    if (match === null) return [0, 0, 0] as [number, number, number];
    const parts = match[1]!.split(',').map(part => Number(part.trim()));
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0] as [number, number, number];
  }, value);
}

function relativeLuminance(rgb: [number, number, number]): number {
  const [red, green, blue] = rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

function ratio(left: [number, number, number], right: [number, number, number]): number {
  const a = relativeLuminance(left); const b = relativeLuminance(right);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * The contrast a rendered element's foreground has against the nearest painted
 * background, measured in the page so the host theme's color() values resolve.
 */
export async function contrastOf(page: Page, selector: string): Promise<number> {
  const values = await page.evaluate((target: string) => {
    const element = document.querySelector<HTMLElement>(target);
    if (element === null) throw new Error('Missing element for contrast: ' + target);
    const background = (start: HTMLElement): string => {
      let current: HTMLElement | null = start;
      while (current !== null) {
        const value = getComputedStyle(current).backgroundColor;
        if (value !== 'rgba(0, 0, 0, 0)' && value !== 'transparent') return value;
        current = current.parentElement;
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    return { color: getComputedStyle(element).color, background: background(element) };
  }, selector);
  return ratio(await channels(page, values.color), await channels(page, values.background));
}

/**
 * The contrast a rendered control boundary has against the surface outside the control.
 *
 * A field stroke is a non-text boundary: the caller sets the minimum (3:1 for a visible
 * control boundary). The stroke is composited over the nearest painted ancestor, which is
 * the panel the field sits on rather than the field's own fill.
 */
export async function borderContrastOf(page: Page, selector: string): Promise<number> {
  const values = await page.evaluate((target: string) => {
    const element = document.querySelector<HTMLElement>(target);
    if (element === null) throw new Error('Missing element for border contrast: ' + target);
    const background = (start: Element | null): string => {
      let current: Element | null = start;
      while (current !== null) {
        const value = getComputedStyle(current).backgroundColor;
        if (value !== 'rgba(0, 0, 0, 0)' && value !== 'transparent') return value;
        current = current.parentElement;
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    return { border: getComputedStyle(element).borderTopColor, background: background(element.parentElement) };
  }, selector);
  const border = rgbaChannels(values.border);
  const background = rgbaChannels(values.background);
  return ratio(overOpaque(border, background), [background[0], background[1], background[2]]);
}

/** Assert one rendered surface stays legible in the current appearance. */
export async function expectLegible(page: Page, selector: string, minimum = 4.5): Promise<void> {
  expect(await contrastOf(page, selector)).toBeGreaterThanOrEqual(minimum);
}

/** The channels of a rendered color, including the alpha that a stroke may carry. */
type Rgba = readonly [number, number, number, number];

function rgbaChannels(value: string): Rgba {
  const colorFunction = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/.exec(value);
  if (colorFunction !== null) {
    return [
      Number(colorFunction[1]) * 255,
      Number(colorFunction[2]) * 255,
      Number(colorFunction[3]) * 255,
      colorFunction[4] === undefined ? 1 : Number(colorFunction[4]),
    ];
  }
  const rgb = /rgba?\(([^)]+)\)/.exec(value);
  if (rgb === null) return [0, 0, 0, 1];
  const parts = rgb[1]!.split(',').map(part => Number(part.trim()));
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
}

/** The color a stroke renders as over an opaque background, alpha included. */
function overOpaque(foreground: Rgba, background: Rgba): [number, number, number] {
  const alpha = foreground[3];
  return [0, 1, 2].map(index => Math.round(foreground[index]! * alpha + background[index]! * (1 - alpha))) as [number, number, number];
}

/**
 * The contrast a rendered SVG stroke has against the nearest painted background,
 * measured in the page so the host theme's color() values resolve; a stroke is a
 * non-text surface, so the caller decides the minimum it must clear.
 */
export async function strokeContrastOf(page: Page, selector: string): Promise<number> {
  const values = await page.evaluate((target: string) => {
    const element = document.querySelector<SVGElement>(target);
    if (element === null) throw new Error('Missing element for stroke contrast: ' + target);
    const background = (start: Element): string => {
      let current: Element | null = start;
      while (current !== null) {
        const value = getComputedStyle(current).backgroundColor;
        if (value !== 'rgba(0, 0, 0, 0)' && value !== 'transparent') return value;
        current = current.parentElement;
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    return { stroke: getComputedStyle(element).stroke, background: background(element) };
  }, selector);
  const stroke = rgbaChannels(values.stroke);
  const background = rgbaChannels(values.background);
  return ratio(overOpaque(stroke, background), [background[0], background[1], background[2]]);
}

/**
 * The contrast a pulsing mark keeps at its least visible animation phase against the
 * background it is actually painted on. Alpha layers between the mark and the first
 * opaque background are composited, and the phase comes from the running animation's
 * own keyframes, so a pulse cannot pass a static check that its dimmest moment fails.
 */
export async function worstPhaseContrast(page: Page, selector: string): Promise<number> {
  const values = await page.evaluate((target: string) => {
    const parsed = (value: string): [number, number, number, number] => {
      const colorFunction = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/.exec(value);
      if (colorFunction !== null) {
        return [Number(colorFunction[1]) * 255, Number(colorFunction[2]) * 255, Number(colorFunction[3]) * 255, colorFunction[4] === undefined ? 1 : Number(colorFunction[4])];
      }
      const rgb = /rgba?\(([^)]+)\)/.exec(value);
      if (rgb === null) return [0, 0, 0, 1];
      const parts = rgb[1]!.split(',').map(part => Number(part.trim()));
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const over = (top: [number, number, number, number], bottom: [number, number, number]): [number, number, number] => [
      top[0] * top[3] + bottom[0] * (1 - top[3]),
      top[1] * top[3] + bottom[1] * (1 - top[3]),
      top[2] * top[3] + bottom[2] * (1 - top[3]),
    ];
    const element = document.querySelector<HTMLElement>(target);
    if (element === null) throw new Error('Missing element for contrast: ' + target);
    const translucent: Array<[number, number, number, number]> = [];
    let base: [number, number, number] = [255, 255, 255];
    let current = element.parentElement;
    while (current !== null) {
      const value = parsed(getComputedStyle(current).backgroundColor);
      if (value[3] > 0) {
        if (value[3] >= 1) { base = [value[0], value[1], value[2]]; break; }
        translucent.push(value);
      }
      current = current.parentElement;
    }
    let backdrop = base;
    for (let index = translucent.length - 1; index >= 0; index -= 1) backdrop = over(translucent[index]!, backdrop);
    let phase = 1;
    for (const animation of element.getAnimations()) {
      const effect = animation.effect as unknown as { getKeyframes?: () => Array<Record<string, unknown>> } | null;
      for (const frame of effect?.getKeyframes?.() ?? []) {
        const opacity = Number(frame['opacity'] ?? 1);
        if (Number.isFinite(opacity)) phase = Math.min(phase, opacity);
      }
    }
    const foreground = parsed(getComputedStyle(element).color);
    const blended = over([foreground[0], foreground[1], foreground[2], foreground[3] * phase], backdrop);
    const text = (rgb: [number, number, number]): string => 'rgb(' + [rgb[0], rgb[1], rgb[2]].map(channel => Math.round(channel)).join(', ') + ')';
    return { foreground: text(blended), background: text(backdrop) };
  }, selector);
  return ratio(await channels(page, values.foreground), await channels(page, values.background));
}
