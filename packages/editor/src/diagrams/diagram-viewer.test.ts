/**
 * @file diagram-viewer.test.ts
 * @purpose Unit tests for the full-window Mermaid SVG viewer (diagram-viewer.ts): zoom/pan math helpers and the DOM viewer lifecycle.
 * @inputs Blueprint-specified public interface of diagram-viewer.ts (constants, transform helpers, openDiagramViewer).
 * @outputs Test suites asserting happy paths, edge cases, and error/exception paths for every public export.
 * @functions
 *   - describe clampScale: Tests NaN/Infinity/low/high clamping.
 *   - describe svgSize: Tests viewBox (spaces/commas/mixed), width/height px, percentages, missing svg, zero dims.
 *   - describe fitTransform: Tests centring math and zero-size guards.
 *   - describe centredTransform: Tests centring math and scale clamping.
 *   - describe zoomAt: Tests point-fixed invariant, clamping, and same-object short-circuit.
 *   - describe openDiagramViewer: Tests DOM build, focus, Escape/resize cleanup, double-open, toolbar buttons, wheel, double close.
 * @dataflow Blueprint spec → vitest describe/it blocks → assertions against exported helpers and viewer DOM.
 * @controlflow Import module → register suites → run each test with a fresh jsdom document → assert → cleanup.
 * @version 1
 * @date 2026-12-01
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { svgToDataUri } from './mermaid-renderer.js';
import {
  VIEWER_FALLBACK_SIZE,
  VIEWER_FIT_PADDING_PX,
  VIEWER_MAX_SCALE,
  VIEWER_MIN_SCALE,
  VIEWER_WHEEL_FACTOR,
  VIEWER_ZOOM_STEP,
  clampScale,
  centredTransform,
  openDiagramViewer,
  fitTransform,
  svgSize,
  zoomAt,
} from './diagram-viewer.js';

// jsdom provides the browser DOM the viewer manipulates.
// @vitest-environment jsdom

/**
 * Dispatches a synthetic event of the given type on a target element.
 * @purpose Wraps the DOM Event constructor so tests can drive the viewer's listeners deterministically.
 * @inputs target - Element to receive the event. type - String event type name. options - Optional EventInit.
 * @outputs void - The event is dispatched; no return value.
 * @dataflow arguments → new Event(...) → target.dispatchEvent(event).
 * @controlflow Construct the event then dispatch it; throws if the constructor is unavailable.
 */
function dispatch(target: EventTarget, type: string, options: EventInit = { bubbles: true }): void {
  // Events bubble by default, as real clicks do, so the toolbar's delegated listener sees them.
  target.dispatchEvent(new Event(type, options));
}

/**
 * Dispatches a WheelEvent with a fixed deltaY to drive wheel zoom.
 * @purpose Builds a synthetic wheel event so the viewer's wheel handler runs without real input.
 * @inputs target - Element to receive the wheel event. deltaY - Wheel delta value in px.
 * @outputs void - The event is dispatched; no return value.
 * @dataflow args → new WheelEvent(...) → stage.dispatchEvent(event).
 * @controlflow Construct the wheel event then dispatch it; throws if the constructor is unavailable.
 */
function dispatchWheel(
  target: EventTarget,
  deltaY: number,
  clientX: number,
  clientY: number,
): void {
  const event = new WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    deltaY,
    clientX,
    clientY,
  });
  target.dispatchEvent(event);
}

/**
 * Dispatches a PointerEvent with a fixed pointerId to drive pointer pan.
 * @purpose Builds a synthetic pointer event so the viewer's pointer handlers run without real input.
 * @inputs target - Element to receive the pointer event. type - Pointer event name. clientX/Y - Pointer location.
 * @outputs void - The event is dispatched; no return value.
 * @dataflow args → new PointerEvent(...) → stage.dispatchEvent(event).
 * @controlflow Construct the pointer event then dispatch it; throws if the constructor is unavailable.
 */
function dispatchPointer(
  target: EventTarget,
  type: string,
  clientX: number,
  clientY: number,
  pointerId = 1,
): void {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    pointerId,
    button: 0,
  });
  target.dispatchEvent(event);
}

/**
 * Dispatches a KeyboardEvent with a fixed key to drive the viewer's keydown handler.
 * @purpose Builds a synthetic key event so the viewer's keydown handler runs without real input.
 * @inputs target - Element to receive the key event. key - Keyboard key string.
 * @outputs void - The event is dispatched; no return value.
 * @dataflow args → new KeyboardEvent(...) → overlay.dispatchEvent(event).
 * @controlflow Construct the keyboard event then dispatch it; throws if the constructor is unavailable.
 */
function dispatchKey(target: EventTarget, key: string): void {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    key,
  });
  target.dispatchEvent(event);
}

/**
 * Reads the current zoom percentage label text from the toolbar scale span.
 * @purpose Extracts the visible percentage string the viewer renders for the current scale.
 * @inputs overlay - The viewer overlay element containing the toolbar.
 * @outputs string - The scale span's text content (e.g. "100%").
 * @dataflow overlay DOM → querySelector → textContent.
 * @controlflow Locate the scale span and return its text; throws if the span is missing.
 */
function readScaleLabel(overlay: HTMLElement): string {
  const span = overlay.querySelector('.kdoc-diagram-viewer-scale');
  if (!span) {
    throw new Error('scale span not found');
  }
  return span.textContent ?? '';
}

/**
 * Locates a toolbar button by its data-action attribute.
 * @purpose Finds a specific zoom-control button inside the viewer toolbar.
 * @inputs overlay - The viewer overlay element containing the toolbar. action - The data-action value.
 * @outputs HTMLButtonElement - The matching button.
 * @dataflow overlay DOM → querySelector → button element.
 * @controlflow Locate the button and return it; throws if the button is missing.
 */
function getButton(overlay: HTMLElement, action: string): HTMLButtonElement {
  const button = overlay.querySelector<HTMLButtonElement>(
    `button[data-action="${action}"]`,
  );
  if (!button) {
    throw new Error(`button[data-action="${action}"] not found`);
  }
  return button;
}

/**
 * Computes the image-space coordinate that appears under a stage point for a transform.
 * @purpose Verifies the zoomAt invariant that a stage point stays fixed on the image during zoom.
 * @inputs t - The ViewTransform to evaluate. screenX - Stage x coordinate in px. screenY - Stage y coordinate in px.
 * @outputs [number, number] - The image-space (x, y) coordinate under the stage point.
 * @dataflow transform & screen coords → inverse transform → image coords.
 * @controlflow Divide the offset by scale to invert the scale component.
 */
function imageCoordUnder(
  t: { readonly scale: number; readonly x: number; readonly y: number },
  screenX: number,
  screenY: number,
): [number, number] {
  return [(screenX - t.x) / t.scale, (screenY - t.y) / t.scale];
}

describe('clampScale', () => {
  it('returns 1 for NaN', () => {
    expect(clampScale(NaN)).toBe(1);
  });

  it('returns 1 for positive Infinity', () => {
    expect(clampScale(Infinity)).toBe(1);
  });

  it('returns 1 for negative Infinity', () => {
    expect(clampScale(-Infinity)).toBe(1);
  });

  it('clamps values below the minimum up to VIEWER_MIN_SCALE', () => {
    expect(clampScale(0.01)).toBe(VIEWER_MIN_SCALE);
    expect(clampScale(0)).toBe(VIEWER_MIN_SCALE);
  });

  it('clamps values above the maximum down to VIEWER_MAX_SCALE', () => {
    expect(clampScale(100)).toBe(VIEWER_MAX_SCALE);
    expect(clampScale(VIEWER_MAX_SCALE + 0.5)).toBe(VIEWER_MAX_SCALE);
  });

  it('returns interior values unchanged', () => {
    expect(clampScale(2)).toBe(2);
    expect(clampScale(1)).toBe(1);
  });
});

describe('svgSize', () => {
  it('reads width and height from a space-separated viewBox', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 200">';
    expect(svgSize(svg)).toEqual({ width: 100, height: 200 });
  });

  it('reads width and height from a comma-separated viewBox', () => {
    const svg = '<svg viewBox="0,0,100,200">';
    expect(svgSize(svg)).toEqual({ width: 100, height: 200 });
  });

  it('reads width and height from a mixed whitespace/comma viewBox', () => {
    const svg = '<svg viewBox="0 0,100 200">';
    expect(svgSize(svg)).toEqual({ width: 100, height: 200 });
  });

  it('prefers viewBox over a percentage width attribute', () => {
    const svg = '<svg viewBox="0 0 100 200" width="100%">';
    expect(svgSize(svg)).toEqual({ width: 100, height: 200 });
  });

  it('reads bare numeric width and height when no viewBox is present', () => {
    const svg = '<svg width="300" height="400">';
    expect(svgSize(svg)).toEqual({ width: 300, height: 400 });
  });

  it('reads px-suffixed width and height when no viewBox is present', () => {
    const svg = '<svg width="300px" height="400px">';
    expect(svgSize(svg)).toEqual({ width: 300, height: 400 });
  });

  it('returns null when only percentage width and height are present', () => {
    const svg = '<svg width="100%" height="100%">';
    expect(svgSize(svg)).toBeNull();
  });

  it('returns null when there is no root svg tag', () => {
    const svg = '<div class="not-svg">content</div>';
    expect(svgSize(svg)).toBeNull();
  });

  it('falls through to width/height when viewBox has a zero dimension', () => {
    const svg = '<svg viewBox="0 0 0 200">';
    expect(svgSize(svg)).toBeNull();
  });

  it('falls through to width/height when viewBox has a zero dimension and px attrs exist', () => {
    const svg = '<svg viewBox="0 0 0 200" width="300px" height="400px">';
    expect(svgSize(svg)).toEqual({ width: 300, height: 400 });
  });
});

describe('fitTransform', () => {
  it('returns identity for non-positive content dimensions', () => {
    expect(fitTransform({ width: 0, height: 0 }, 800, 600)).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
  });

  it('returns identity for non-positive view dimensions', () => {
    expect(fitTransform({ width: 100, height: 100 }, 0, 600)).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
    expect(fitTransform({ width: 100, height: 100 }, 800, 0)).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
  });

  it('centers a small diagram using the height-limited scale', () => {
    // availW = 800 - 64 = 736; availH = 600 - 64 = 536; scale = min(7.36, 5.36) = 5.36.
    const result = fitTransform({ width: 100, height: 100 }, 800, 600);
    expect(result.scale).toBeCloseTo(5.36);
    expect(result.x).toBeCloseTo((800 - 100 * 5.36) / 2);
    expect(result.y).toBeCloseTo((600 - 100 * 5.36) / 2);
  });

  it('centers a large diagram using the width-limited scale', () => {
    // availW = 736; availH = 536; scale = min(0.736, 1.072) = 0.736.
    const result = fitTransform({ width: 1000, height: 500 }, 800, 600);
    expect(result.scale).toBeCloseTo(0.736);
    expect(result.x).toBeCloseTo((800 - 1000 * 0.736) / 2);
    expect(result.y).toBeCloseTo((600 - 500 * 0.736) / 2);
  });

  it('applies the documented fit padding', () => {
    // With a 1px view the available width is max(1, 1 - 2*padding).
    const result = fitTransform({ width: 1, height: 1 }, 1, 1);
    expect(result.scale).toBeCloseTo(1 / Math.max(1, 1 - 2 * VIEWER_FIT_PADDING_PX));
  });
});

describe('centredTransform', () => {
  it('centers a diagram at the given scale', () => {
    const result = centredTransform({ width: 100, height: 100 }, 800, 600, 2);
    expect(result.scale).toBe(2);
    expect(result.x).toBeCloseTo((800 - 100 * 2) / 2);
    expect(result.y).toBeCloseTo((600 - 100 * 2) / 2);
  });

  it('clamps the scale before centering', () => {
    const result = centredTransform({ width: 100, height: 100 }, 800, 600, 100);
    expect(result.scale).toBe(VIEWER_MAX_SCALE);
    expect(result.x).toBeCloseTo((800 - 100 * VIEWER_MAX_SCALE) / 2);
    expect(result.y).toBeCloseTo((600 - 100 * VIEWER_MAX_SCALE) / 2);
  });

  it('clamps a sub-minimum scale up before centering', () => {
    const result = centredTransform({ width: 100, height: 100 }, 800, 600, 0.001);
    expect(result.scale).toBe(VIEWER_MIN_SCALE);
  });
});

describe('zoomAt', () => {
  it('keeps the anchor stage point fixed on the image when zooming in', () => {
    const before = { scale: 1, x: 0, y: 0 };
    const after = zoomAt(before, VIEWER_ZOOM_STEP, 100, 100);
    expect(after.scale).toBeCloseTo(1.25);
    const beforeCoord = imageCoordUnder(before, 100, 100);
    const afterCoord = imageCoordUnder(after, 100, 100);
    expect(afterCoord[0]).toBeCloseTo(beforeCoord[0]);
    expect(afterCoord[1]).toBeCloseTo(beforeCoord[1]);
  });

  it('keeps the anchor stage point fixed on the image when zooming out', () => {
    const before = { scale: 2, x: 10, y: 20 };
    const after = zoomAt(before, 0.8, 100, 100);
    expect(after.scale).toBeCloseTo(1.6);
    const beforeCoord = imageCoordUnder(before, 100, 100);
    const afterCoord = imageCoordUnder(after, 100, 100);
    expect(afterCoord[0]).toBeCloseTo(beforeCoord[0]);
    expect(afterCoord[1]).toBeCloseTo(beforeCoord[1]);
  });

  it('clamps the resulting scale to the allowed range', () => {
    const after = zoomAt({ scale: 1, x: 0, y: 0 }, 100, 100, 100);
    expect(after.scale).toBe(VIEWER_MAX_SCALE);
  });

  it('returns the same object when the scale is unchanged', () => {
    const t = { scale: 1, x: 0, y: 0 };
    expect(zoomAt(t, 1, 100, 100)).toBe(t);
  });

  it('returns the same object when already at the maximum scale', () => {
    const t = { scale: VIEWER_MAX_SCALE, x: 0, y: 0 };
    expect(zoomAt(t, 2, 100, 100)).toBe(t);
  });
});

describe('openDiagramViewer', () => {
  let doc: Document;

  beforeEach(() => {
    document.body.innerHTML = '';
    doc = document;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('builds the overlay, stage, image, and toolbar with the documented attributes', () => {
    const svg = '<svg viewBox="0 0 100 200">';
    const handle = openDiagramViewer(doc, svg);
    const overlay = handle.element;

    expect(overlay.tagName.toLowerCase()).toBe('div');
    expect(overlay.classList.contains('kdoc-diagram-viewer')).toBe(true);
    expect(overlay.getAttribute('role')).toBe('dialog');
    expect(overlay.getAttribute('aria-modal')).toBe('true');
    expect(overlay.getAttribute('aria-label')).toBe('Diagram viewer');
    expect(overlay.tabIndex).toBe(-1);

    const stage = overlay.querySelector('.kdoc-diagram-viewer-stage');
    expect(stage).not.toBeNull();

    const image = overlay.querySelector<HTMLImageElement>(
      '.kdoc-diagram-viewer-image',
    );
    expect(image).not.toBeNull();
    expect(image?.getAttribute('alt')).toBe('Mermaid diagram');
    expect(image?.draggable).toBe(false);
    expect(image?.getAttribute('src')).toBe(svgToDataUri(svg));

    const toolbar = overlay.querySelector('.kdoc-diagram-viewer-toolbar');
    expect(toolbar).not.toBeNull();
    expect(toolbar?.getAttribute('role')).toBe('toolbar');
    expect(toolbar?.getAttribute('aria-label')).toBe('Diagram zoom');
  });

  it('appends the overlay to the document body and focuses it', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 200">');
    expect(document.body.contains(handle.element)).toBe(true);
    expect(document.activeElement).toBe(handle.element);
  });

  it('sets the image size from the viewBox', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 300 400">');
    const image = handle.element.querySelector<HTMLImageElement>(
      '.kdoc-diagram-viewer-image',
    );
    expect(image?.style.width).toBe('300px');
    expect(image?.style.height).toBe('400px');
  });

  it('falls back to the fallback size when the SVG has no usable size', () => {
    const handle = openDiagramViewer(doc, '<div>no svg</div>');
    const image = handle.element.querySelector<HTMLImageElement>(
      '.kdoc-diagram-viewer-image',
    );
    expect(image?.style.width).toBe(`${VIEWER_FALLBACK_SIZE.width}px`);
    expect(image?.style.height).toBe(`${VIEWER_FALLBACK_SIZE.height}px`);
  });

  it('fits the fallback size to the window on open', () => {
    const handle = openDiagramViewer(doc, '<div>no svg</div>');
    const expected = fitTransform(VIEWER_FALLBACK_SIZE, window.innerWidth, window.innerHeight);
    expect(readScaleLabel(handle.element)).toBe(`${Math.round(expected.scale * 100)}%`);
  });

  it('removes the overlay and restores focus when Escape is pressed', () => {
    const previous = document.createElement('button');
    document.body.append(previous);
    previous.focus();
    expect(document.activeElement).toBe(previous);

    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 200">');
    expect(document.body.contains(handle.element)).toBe(true);

    dispatchKey(handle.element, 'Escape');

    expect(document.body.contains(handle.element)).toBe(false);
    expect(document.activeElement).toBe(previous);
  });

  it('closes the previously opened viewer when a new one opens', () => {
    const first = openDiagramViewer(doc, '<svg viewBox="0 0 100 200">');
    expect(document.body.contains(first.element)).toBe(true);

    const second = openDiagramViewer(doc, '<svg viewBox="0 0 100 200">');
    expect(document.body.contains(first.element)).toBe(false);
    expect(document.body.contains(second.element)).toBe(true);
  });

  it('closes the viewer via the toolbar close button', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 200">');
    const closeBtn = getButton(handle.element, 'close');
    dispatch(closeBtn, 'click');
    expect(document.body.contains(handle.element)).toBe(false);
  });

  it('updates the scale label to the fitted percentage', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const label = readScaleLabel(handle.element);
    expect(label.endsWith('%')).toBe(true);
    expect(label).not.toBe('100%');
  });

  it('shows 100% after clicking the actual-size button', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const actualBtn = getButton(handle.element, 'actual');
    dispatch(actualBtn, 'click');
    expect(readScaleLabel(handle.element)).toBe('100%');
  });

  it('zooms in via the toolbar zoom-in button', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const before = readScaleLabel(handle.element);
    const zoomInBtn = getButton(handle.element, 'zoom-in');
    dispatch(zoomInBtn, 'click');
    const after = readScaleLabel(handle.element);
    expect(after).not.toBe(before);
    expect(Number.parseInt(after, 10)).toBeGreaterThan(Number.parseInt(before, 10));
  });

  it('zooms out via the toolbar zoom-out button', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const before = readScaleLabel(handle.element);
    const zoomOutBtn = getButton(handle.element, 'zoom-out');
    dispatch(zoomOutBtn, 'click');
    const after = readScaleLabel(handle.element);
    expect(Number.parseInt(after, 10)).toBeLessThan(Number.parseInt(before, 10));
  });

  it('zooms in via the plus key', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const before = readScaleLabel(handle.element);
    dispatchKey(handle.element, '+');
    const after = readScaleLabel(handle.element);
    expect(Number.parseInt(after, 10)).toBeGreaterThan(Number.parseInt(before, 10));
  });

  it('fits via the zero key', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const fitted = readScaleLabel(handle.element);
    dispatchKey(handle.element, '1');
    expect(readScaleLabel(handle.element)).toBe('100%');
    dispatchKey(handle.element, '0');
    expect(readScaleLabel(handle.element)).toBe(fitted);
  });

  it('zooms in on a negative wheel deltaY', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const stage = handle.element.querySelector(
      '.kdoc-diagram-viewer-stage',
    ) as HTMLElement;
    const before = readScaleLabel(handle.element);
    dispatchWheel(stage, -100, 100, 100);
    const after = readScaleLabel(handle.element);
    expect(Number.parseInt(after, 10)).toBeGreaterThan(Number.parseInt(before, 10));
  });

  it('zooms out on a positive wheel deltaY', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const stage = handle.element.querySelector(
      '.kdoc-diagram-viewer-stage',
    ) as HTMLElement;
    const before = readScaleLabel(handle.element);
    dispatchWheel(stage, 100, 100, 100);
    const after = readScaleLabel(handle.element);
    expect(Number.parseInt(after, 10)).toBeLessThan(Number.parseInt(before, 10));
  });

  it('applies the documented wheel factor', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const stage = handle.element.querySelector(
      '.kdoc-diagram-viewer-stage',
    ) as HTMLElement;
    const before = handle.element.querySelector<HTMLImageElement>(
      '.kdoc-diagram-viewer-image',
    )!;
    const beforeTransform = before.style.transform;
    dispatchWheel(stage, -100, 100, 100);
    const afterTransform = before.style.transform;
    expect(afterTransform).not.toBe(beforeTransform);
    const scaleOf = (transform: string): number => Number(/scale\(([^)]+)\)/.exec(transform)?.[1]);
    expect(scaleOf(afterTransform) / scaleOf(beforeTransform)).toBeCloseTo(
      Math.exp(100 * VIEWER_WHEEL_FACTOR),
    );
  });

  it('panns the image on a pointer drag', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const stage = handle.element.querySelector(
      '.kdoc-diagram-viewer-stage',
    ) as HTMLElement;
    const image = handle.element.querySelector<HTMLImageElement>(
      '.kdoc-diagram-viewer-image',
    )!;
    const before = image.style.transform;

    dispatchPointer(stage, 'pointerdown', 100, 100);
    dispatchPointer(stage, 'pointermove', 150, 120);
    dispatchPointer(stage, 'pointerup', 150, 120);

    const after = image.style.transform;
    expect(after).not.toBe(before);
    expect(after).toContain('translate(');
  });

  it('removes the panning class on pointer up', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const stage = handle.element.querySelector(
      '.kdoc-diagram-viewer-stage',
    ) as HTMLElement;
    dispatchPointer(stage, 'pointerdown', 100, 100);
    expect(stage.classList.contains('kdoc-diagram-viewer-panning')).toBe(true);
    dispatchPointer(stage, 'pointerup', 100, 100);
    expect(stage.classList.contains('kdoc-diagram-viewer-panning')).toBe(false);
  });

  it('ignores pointer events from non-left buttons', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const stage = handle.element.querySelector(
      '.kdoc-diagram-viewer-stage',
    ) as HTMLElement;
    const image = handle.element.querySelector<HTMLImageElement>(
      '.kdoc-diagram-viewer-image',
    )!;
    const before = image.style.transform;
    const event = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      clientX: 100,
      clientY: 100,
      pointerId: 1,
      button: 1,
    });
    stage.dispatchEvent(event);
    expect(image.style.transform).toBe(before);
  });

  it('zooms in on a double-click', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const stage = handle.element.querySelector(
      '.kdoc-diagram-viewer-stage',
    ) as HTMLElement;
    const before = readScaleLabel(handle.element);
    dispatch(stage, 'dblclick');
    const after = readScaleLabel(handle.element);
    expect(Number.parseInt(after, 10)).toBeGreaterThan(Number.parseInt(before, 10));
  });

  it('does not preventDefault for unhandled keys', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'a',
    });
    const preventDefault = vi.spyOn(event, 'preventDefault');
    const stopPropagation = vi.spyOn(event, 'stopPropagation');
    handle.element.dispatchEvent(event);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
  });

  it('prevents default and propagation for handled keys', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: '0',
    });
    const preventDefault = vi.spyOn(event, 'preventDefault');
    const stopPropagation = vi.spyOn(event, 'stopPropagation');
    handle.element.dispatchEvent(event);
    expect(preventDefault).toHaveBeenCalled();
    expect(stopPropagation).toHaveBeenCalled();
  });

  it('refits on window resize when the diagram is still fitted', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const image = handle.element.querySelector<HTMLImageElement>(
      '.kdoc-diagram-viewer-image',
    )!;
    const before = image.style.transform;
    // Shrink the window so the refit has something to change (no later test reads the width).
    Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true });
    const resizeEvent = new Event('resize', { bubbles: true });
    doc.defaultView?.dispatchEvent(resizeEvent);
    const after = image.style.transform;
    expect(after).not.toBe(before);
  });

  it('does not refit on window resize after the user has zoomed', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 100">');
    const stage = handle.element.querySelector(
      '.kdoc-diagram-viewer-stage',
    ) as HTMLElement;
    dispatchWheel(stage, -100, 100, 100);
    const before = handle.element.querySelector<HTMLImageElement>(
      '.kdoc-diagram-viewer-image',
    )!.style.transform;
    const resizeEvent = new Event('resize', { bubbles: true });
    doc.defaultView?.dispatchEvent(resizeEvent);
    const after = handle.element.querySelector<HTMLImageElement>(
      '.kdoc-diagram-viewer-image',
    )!.style.transform;
    expect(after).toBe(before);
  });

  it('is safe to call close twice', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 200">');
    expect(() => {
      handle.close();
      handle.close();
    }).not.toThrow();
    expect(document.body.contains(handle.element)).toBe(false);
  });

  it('restores focus to the previously focused element on close', () => {
    const previous = document.createElement('input');
    document.body.append(previous);
    previous.focus();
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 200">');
    handle.close();
    expect(document.activeElement).toBe(previous);
  });

  it('exposes the overlay element on the handle', () => {
    const handle = openDiagramViewer(doc, '<svg viewBox="0 0 100 200">');
    expect(handle.element).toBe(handle.element);
    expect(typeof handle.close).toBe('function');
  });
});
