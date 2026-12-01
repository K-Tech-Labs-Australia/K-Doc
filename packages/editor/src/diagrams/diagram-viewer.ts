/**
 * @file diagram-viewer.ts
 * @purpose Provides a full-window, keyboard-and-pointer accessible viewer for a rendered Mermaid SVG with zoom, pan, fit and actual-size controls.
 * @inputs A DOM Document and a rendered SVG string, plus user pointer, wheel and keyboard events on the viewer.
 * @outputs A DiagramViewerHandle exposing the viewer element and a close() method; mutates the scale label and image transform.
 * @functions
 *   - clampScale: Constrains a zoom factor to the allowed minimum and maximum range.
 *   - svgSize: Extracts the intrinsic width and height of an SVG string from viewBox or width/height attributes.
 *   - fitTransform: Computes a transform that scales a diagram to fit the view while centring it.
 *   - centredTransform: Computes a centred transform at a specific (clamped) scale.
 *   - zoomAt: Computes a transform that keeps a stage point fixed while changing scale.
 *   - openDiagramViewer: Builds and attaches the viewer overlay, wiring all event handlers.
 * @dataflow SVG string → svgSize → initial size → fitTransform → apply → image transform and scale label.
 * @controlflow Open → build DOM → fit → focus → attach handlers → respond to events → close on demand.
 * @version 1
 * @date 2026-12-01
 */

import { svgToDataUri } from './mermaid-renderer.js';

/** Smallest zoom factor the viewer allows. */
export const VIEWER_MIN_SCALE = 0.1;
/** Largest zoom factor the viewer allows. */
export const VIEWER_MAX_SCALE = 16;
/** Factor one zoom-in or zoom-out step (button or key) multiplies the scale by. */
export const VIEWER_ZOOM_STEP = 1.25;
/** Wheel sensitivity: the scale is multiplied by Math.exp(-deltaY * VIEWER_WHEEL_FACTOR). */
export const VIEWER_WHEEL_FACTOR = 0.0015;
/** Space in CSS px kept between a fitted diagram and the edge of the window. */
export const VIEWER_FIT_PADDING_PX = 32;
/** Size used when the SVG carries no usable size and the image reports none. */
export const VIEWER_FALLBACK_SIZE = { width: 800, height: 600 } as const;

export interface ViewTransform {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
} // x,y = translate in CSS px of the image's top-left corner inside the stage
export interface SvgSize {
  readonly width: number;
  readonly height: number;
}
export interface DiagramViewerHandle {
  readonly element: HTMLElement;
  close(): void;
}

/**
 * Constrains a zoom factor to the allowed minimum and maximum range.
 *
 * @purpose Normalises an arbitrary scale into a usable zoom factor, rejecting non-finite input.
 * @inputs scale - The raw zoom factor to constrain.
 * @outputs number - The clamped scale, or 1 when the input is NaN or non-finite.
 * @dataflow scale input → finiteness check → clamp into [VIEWER_MIN_SCALE, VIEWER_MAX_SCALE].
 * @controlflow Check if scale is finite → if not return 1 → otherwise clamp between the bounds.
 */
export function clampScale(scale: number): number {
  // Check if the scale is NaN or non-finite (±Infinity); such values are unusable as a zoom factor.
  if (!Number.isFinite(scale)) {
    // Reject non-finite input and fall back to the neutral scale of 1.
    return 1;
  } else {
    // Scale is finite; clamp it into the allowed [VIEWER_MIN_SCALE, VIEWER_MAX_SCALE] range.
    return Math.min(VIEWER_MAX_SCALE, Math.max(VIEWER_MIN_SCALE, scale));
  }
}

/**
 * Extracts the intrinsic width and height of a rendered SVG string.
 *
 * @purpose Reads size information from the root <svg> tag, preferring viewBox over width/height attributes.
 * @inputs svg - A rendered SVG XML string.
 * @outputs SvgSize | null - The intrinsic size, or null when no usable size can be determined.
 * @dataflow svg string → root <svg> tag → viewBox → width/height attributes → SvgSize or null.
 * @controlflow Match the <svg> tag → try viewBox → try width/height → return size or null.
 */
export function svgSize(svg: string): SvgSize | null {
  // Match only the opening <svg> tag of the document; ignore any nested <svg> elements.
  const svgTagMatch = svg.match(/<svg\b[^>]*>/i);

  // Check if there is no <svg> opening tag in the string.
  if (svgTagMatch === null) {
    // No root SVG element present; the input is not an SVG document.
    return null;
  } else {
    // An <svg> opening tag exists; inspect it for size information.
  }

  const tag = svgTagMatch[0];

  // Look for a viewBox attribute on the <svg> tag.
  const viewBoxMatch = tag.match(/\bviewBox\s*=\s*["']([^"']+)["']/i);

  // Check if a viewBox attribute is present.
  if (viewBoxMatch !== null) {
    // Split the viewBox value on whitespace and/or commas into tokens.
    const tokens = (viewBoxMatch[1] ?? '').trim().split(/[\s,]+/);

    // Check if exactly four tokens were produced (a valid viewBox has four numbers).
    if (tokens.length === 4) {
      // Parse each token as a finite number.
      const numbers = tokens.map((token) => Number(token));

      // Check if all four parsed values are finite numbers.
      if (
        Number.isFinite(numbers[0]) &&
        Number.isFinite(numbers[1]) &&
        Number.isFinite(numbers[2]) &&
        Number.isFinite(numbers[3])
      ) {
        // viewBox width and height are the third and fourth values; require them positive.
        const vbWidth = numbers[2] ?? Number.NaN;
        const vbHeight = numbers[3] ?? Number.NaN;
        if (vbWidth > 0 && vbHeight > 0) {
          // Return the viewBox-derived width and height.
          return { width: vbWidth, height: vbHeight };
        } else {
          // viewBox has a zero or negative width/height; treat as unusable and fall through.
        }
      } else {
        // Not all four viewBox values are finite; fall through to attribute checks.
      }
    } else {
      // viewBox did not yield exactly four tokens; fall through to attribute checks.
    }
  } else {
    // No viewBox attribute present; fall through to width/height attribute checks.
  }

  // Look for a width attribute on the <svg> tag.
  const widthMatch = tag.match(/\bwidth\s*=\s*["']([\d.]+)(px)?["']/i);

  // Check if a width attribute is present.
  if (widthMatch === null) {
    // No usable width attribute; cannot determine size.
    return null;
  } else {
    // A width attribute is present; continue to check height.
  }

  // Look for a height attribute on the <svg> tag.
  const heightMatch = tag.match(/\bheight\s*=\s*["']([\d.]+)(px)?["']/i);

  // Check if a height attribute is present.
  if (heightMatch === null) {
    // No usable height attribute; cannot determine size.
    return null;
  } else {
    // A height attribute is present; parse both dimensions.
  }

  const width = Number(widthMatch[1]);
  const height = Number(heightMatch[1]);

  // Check if both parsed dimensions are finite and positive.
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    // Return the width and height from the attributes.
    return { width, height };
  } else {
    // Dimensions are not finite or not positive; treat as unusable.
    return null;
  }
}

/**
 * Computes a transform that scales a diagram to fit the view while centring it.
 *
 * @purpose Scales the content to the largest size that fits both axes, then centres it in the view.
 * @inputs content - The intrinsic size of the diagram.
 * @inputs viewWidth - The available view width in CSS px.
 * @inputs viewHeight - The available view height in CSS px.
 * @outputs ViewTransform - The fitted, centred transform.
 * @dataflow content & view dimensions → available space → fit scale → centred translate → ViewTransform.
 * @controlflow Check for non-positive dimensions → compute available space → fit scale → centre.
 */
export function fitTransform(
  content: SvgSize,
  viewWidth: number,
  viewHeight: number,
): ViewTransform {
  // Check if any dimension is non-positive; a degenerate diagram or view cannot be fitted.
  if (content.width <= 0 || content.height <= 0 || viewWidth <= 0 || viewHeight <= 0) {
    // Return the neutral transform so callers fall back to a default, untransformed view.
    return { scale: 1, x: 0, y: 0 };
  } else {
    // Compute the available space after subtracting the fit padding on each axis.
    const availW = Math.max(1, viewWidth - 2 * VIEWER_FIT_PADDING_PX);
    const availH = Math.max(1, viewHeight - 2 * VIEWER_FIT_PADDING_PX);

    // Choose the scale that fits both axes, clamped to the allowed zoom range.
    const scale = clampScale(Math.min(availW / content.width, availH / content.height));

    // Centre the diagram horizontally and vertically within the view.
    const x = (viewWidth - content.width * scale) / 2;
    const y = (viewHeight - content.height * scale) / 2;

    // Return the centred, fitted transform.
    return { scale, x, y };
  }
}

/**
 * Computes a centred transform at a specific scale.
 *
 * @purpose Centres the diagram in the view at the given (clamped) scale.
 * @inputs content - The intrinsic size of the diagram.
 * @inputs viewWidth - The available view width in CSS px.
 * @inputs viewHeight - The available view height in CSS px.
 * @inputs scale - The requested zoom factor, clamped to the allowed range.
 * @outputs ViewTransform - The centred transform at the clamped scale.
 * @dataflow content & view dimensions → clamped scale → centred translate → ViewTransform.
 * @controlflow Clamp scale → centre horizontally and vertically → return transform.
 */
export function centredTransform(
  content: SvgSize,
  viewWidth: number,
  viewHeight: number,
  scale: number,
): ViewTransform {
  // Clamp the requested scale into the allowed zoom range.
  const s = clampScale(scale);

  // Centre the diagram horizontally within the view at the given scale.
  const x = (viewWidth - content.width * s) / 2;

  // Centre the diagram vertically within the view at the given scale.
  const y = (viewHeight - content.height * s) / 2;

  // Return the centred transform at the clamped scale.
  return { scale: s, x, y };
}

/**
 * Computes a transform that keeps a stage point fixed while changing scale.
 *
 * @purpose Applies a zoom factor about a fixed stage point (cx, cy), keeping that point stationary on screen.
 * @inputs t - The current transform.
 * @inputs factor - The multiplicative zoom factor to apply.
 * @inputs cx - The stage point x-coordinate under the zoom pivot, in CSS px.
 * @inputs cy - The stage point y-coordinate under the zoom pivot, in CSS px.
 * @outputs ViewTransform - The new transform, or the same object if the scale did not change.
 * @dataflow current transform & factor → new scale & ratio → adjusted translate → ViewTransform.
 * @controlflow Compute new scale → if unchanged return current → otherwise recompute translate about the pivot.
 */
export function zoomAt(
  t: ViewTransform,
  factor: number,
  cx: number,
  cy: number,
): ViewTransform {
  // Compute the new scale clamped to the allowed zoom range.
  const newScale = clampScale(t.scale * factor);

  // Ratio of new to old scale; a ratio of 1 means the clamp prevented any change.
  const ratio = newScale / t.scale;

  // Check if the scale did not change (ratio is exactly 1), e.g. already at a clamp limit.
  if (ratio === 1) {
    // No scaling occurred; return the same transform object unchanged.
    return t;
  } else {
    // The scale changed; recompute the translate so the point under the cursor stays fixed.
    const x = cx - (cx - t.x) * ratio;
    const y = cy - (cy - t.y) * ratio;

    // Return the new transform with the adjusted translate and new scale.
    return { scale: newScale, x, y };
  }
}

/** Module-level handle of the currently open viewer, so opening one closes the previous. */
let current: DiagramViewerHandle | null = null;

/**
 * Builds and attaches a full-window diagram viewer for the given SVG.
 *
 * @purpose Creates an accessible overlay with zoom, pan, fit and actual-size controls, wired to pointer, wheel and keyboard events.
 * @inputs doc - The DOM Document used to build and own the viewer elements.
 * @inputs svg - A rendered SVG string to display.
 * @outputs DiagramViewerHandle - Handle exposing the viewer element and a close() method.
 * @dataflow svg string → size extraction → DOM build → fit → focus → event handlers → live updates.
 * @controlflow Close any existing viewer → build DOM → fit → focus → attach handlers → return handle.
 */
export function openDiagramViewer(doc: Document, svg: string): DiagramViewerHandle {
  // Close any previously open viewer so only one is ever attached.
  if (current !== null) {
    current.close();
  } else {
    // No existing viewer to close.
  }

  // Determine the diagram size, falling back to a default when the SVG has no usable size.
  const markupSize: SvgSize | null = svgSize(svg);
  let size: SvgSize = markupSize ?? VIEWER_FALLBACK_SIZE;

  // The current transform; assigned by the first apply() call before it is read.
  let view: ViewTransform;

  // Tracks whether the viewer has been closed so handlers stop firing.
  let closed = false;

  // Remember the previously focused element so focus can be restored on close.
  const previousFocus = doc.activeElement;

  // Build the overlay element.
  const overlay = doc.createElement('div');
  overlay.className = 'kdoc-diagram-viewer';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Diagram viewer');
  overlay.setAttribute('tabindex', '-1');

  // Build the stage element that clips and receives pointer/wheel events.
  const stage = doc.createElement('div');
  stage.className = 'kdoc-diagram-viewer-stage';

  // Build the image element that renders the SVG via a data URI.
  const image = doc.createElement('img');
  image.className = 'kdoc-diagram-viewer-image';
  image.setAttribute('alt', 'Mermaid diagram');
  image.setAttribute('draggable', 'false');
  image.src = svgToDataUri(svg);

  // Build the toolbar element that hosts the zoom controls.
  const toolbar = doc.createElement('div');
  toolbar.className = 'kdoc-diagram-viewer-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Diagram zoom');

  // Create a helper that builds a toolbar button with the given action, label and title.
  const makeButton = (
    action: string,
    text: string,
    title: string,
  ): HTMLButtonElement => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'kdoc-diagram-viewer-button';
    button.dataset.action = action;
    button.textContent = text;
    button.setAttribute('title', title);
    button.setAttribute('aria-label', title);
    return button;
  };

  // Append the zoom-out button.
  toolbar.appendChild(makeButton('zoom-out', '−', 'Zoom out (-)'));

  // Create the live scale label element.
  const scaleLabel = doc.createElement('span');
  scaleLabel.className = 'kdoc-diagram-viewer-scale';
  scaleLabel.setAttribute('aria-live', 'polite');
  toolbar.appendChild(scaleLabel);

  // Append the zoom-in button.
  toolbar.appendChild(makeButton('zoom-in', '+', 'Zoom in (+)'));

  // Append the fit button.
  toolbar.appendChild(makeButton('fit', 'Fit', 'Fit to window (0)'));

  // Append the actual-size button.
  toolbar.appendChild(makeButton('actual', '100%', 'Actual size (1)'));

  // Append the close button.
  toolbar.appendChild(makeButton('close', '×', 'Close (Esc)'));

  // Assemble the DOM tree: image inside stage, toolbar after stage inside overlay.
  stage.appendChild(image);
  overlay.appendChild(stage);
  overlay.appendChild(toolbar);

  // Set the image's intrinsic CSS size so it renders at diagram size before scaling.
  image.style.width = `${size.width}px`;
  image.style.height = `${size.height}px`;

  // Read the current view width and height from the stage's bounding rect.
  const stageSize = (): { width: number; height: number } => {
    const rect = stage.getBoundingClientRect();

    // Check if the stage has a zero dimension (detached or test environment).
    if (rect.width === 0 || rect.height === 0) {
      // Fall back to the viewport size when the stage reports no area.
      return {
        width: rect.width === 0 ? (doc.defaultView?.innerWidth ?? VIEWER_FALLBACK_SIZE.width) : rect.width,
        height: rect.height === 0 ? (doc.defaultView?.innerHeight ?? VIEWER_FALLBACK_SIZE.height) : rect.height,
      };
    } else {
      // The stage has a usable area; use its measured dimensions directly.
      return { width: rect.width, height: rect.height };
    }
  };

  // Tracks whether the last apply() was a fit, used to decide whether resize should refit.
  let fitted = true;

  // Apply a transform: update state, set the image transform and refresh the scale label.
  // isFit is true only on the fit path, so a resize refits until the user zooms or pans.
  const apply = (next: ViewTransform, isFit = false): void => {
    view = next;
    fitted = isFit;
    image.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.scale})`;
    scaleLabel.textContent = `${Math.round(next.scale * 100)}%`;
  };

  // Fit the diagram to the current view size.
  const fit = (): void => {
    const { width, height } = stageSize();
    apply(fitTransform(size, width, height), true);
  };

  // Show the diagram at actual size (scale 1), centred.
  const actual = (): void => {
    const { width, height } = stageSize();
    apply(centredTransform(size, width, height, 1));
  };

  // Zoom by a factor about the centre of the stage.
  const step = (factor: number): void => {
    const { width, height } = stageSize();
    apply(zoomAt(view, factor, width / 2, height / 2));
  };

  // Update the diagram size from the loaded image and refit when possible.
  const onImageLoad = (): void => {
    // Check if the loaded image reports a usable size.
    if (image.naturalWidth > 0 && image.naturalHeight > 0) {
      // Use the image's real dimensions and refit to the view.
      size = { width: image.naturalWidth, height: image.naturalHeight };
      image.style.width = `${image.naturalWidth}px`;
      image.style.height = `${image.naturalHeight}px`;
      fit();
    } else {
      // The image reports no usable size; keep the fallback size and fitted state.
    }
  };

  // Attach the load listener only when the SVG had no usable size from its markup.
  if (markupSize === null) {
    image.addEventListener('load', onImageLoad);
  } else {
    // The SVG size is already known; no need to wait for the load event.
  }

  // Handle toolbar clicks by delegating to the appropriate action.
  const onClick = (event: Event): void => {
    // Check if the click target is (or is inside) a toolbar button.
    if (event.target instanceof Element) {
      const button = event.target.closest<HTMLButtonElement>('button[data-action]');

      // Check if the click landed on a toolbar button.
      if (button !== null) {
        // Dispatch based on the button's data-action.
        switch (button.dataset.action) {
          case 'zoom-in':
            // Zoom in by one step.
            step(VIEWER_ZOOM_STEP);
            break;
          case 'zoom-out':
            // Zoom out by one step.
            step(1 / VIEWER_ZOOM_STEP);
            break;
          case 'fit':
            // Fit the diagram to the window.
            fit();
            break;
          case 'actual':
            // Show the diagram at actual size.
            actual();
            break;
          case 'close':
            // Close the viewer.
            close();
            break;
          default:
            // Unknown action; do nothing.
            break;
        }
      } else {
        // The click was not on a toolbar button; ignore it.
      }
    } else {
      // The click target is not an Element; ignore it.
    }
  };

  // Handle wheel zoom on the stage.
  const onWheel = (event: WheelEvent): void => {
    // Prevent the page from scrolling while zooming the diagram.
    event.preventDefault();

    // Compute the zoom factor from the wheel delta.
    const factor = Math.exp(-event.deltaY * VIEWER_WHEEL_FACTOR);

    // Convert the cursor position into stage coordinates and zoom about that point.
    const rect = stage.getBoundingClientRect();
    apply(zoomAt(view, factor, event.clientX - rect.left, event.clientY - rect.top));
  };

  // State for an in-progress pan drag.
  let drag: { id: number; lastX: number; lastY: number } | null = null;

  // Handle the start of a pan drag with the left mouse button.
  const onPointerDown = (event: PointerEvent): void => {
    // Check if the pressed button is the left mouse button.
    if (event.button === 0) {
      // Begin a drag bound to this pointer.
      drag = { id: event.pointerId, lastX: event.clientX, lastY: event.clientY };

      // Capture the pointer so moves are tracked even outside the stage.
      try {
        stage.setPointerCapture?.(event.pointerId);
      } catch (error) {
        // Check if the failure is the expected DOMException from a test environment.
        if (error instanceof DOMException) {
          // Ignore the DOMException; pointer capture is unavailable in tests.
        } else {
          // A different error occurred; rethrow it rather than swallowing it.
          throw error;
        }
      }

      // Indicate the panning state visually.
      stage.classList.add('kdoc-diagram-viewer-panning');

      // Prevent default so the browser does not start text or image selection.
      event.preventDefault();
    } else {
      // A non-left button was pressed; do not start a pan.
    }
  };

  // Handle movement during a pan drag.
  const onPointerMove = (event: PointerEvent): void => {
    // Check if a drag is in progress and belongs to the moving pointer.
    if (drag !== null && drag.id === event.pointerId) {
      // Compute the movement since the last move and translate by that delta.
      const dx = event.clientX - drag.lastX;
      const dy = event.clientY - drag.lastY;
      apply({ scale: view.scale, x: view.x + dx, y: view.y + dy });

      // Record the current position for the next move.
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
    } else {
      // No matching drag is in progress; ignore the move.
    }
  };

  // Handle the end of a pan drag.
  const onPointerUp = (event: PointerEvent): void => {
    // Check if the released pointer is the one that started the drag.
    if (drag !== null && drag.id === event.pointerId) {
      // End the drag and clear the panning state.
      drag = null;
      stage.classList.remove('kdoc-diagram-viewer-panning');
    } else {
      // The released pointer is not the drag pointer; ignore it.
    }
  };

  // Handle double-click zoom, doubling the scale about the click point.
  const onDblClick = (event: MouseEvent): void => {
    // Convert the cursor position into stage coordinates and zoom about that point.
    const rect = stage.getBoundingClientRect();
    apply(zoomAt(view, 2, event.clientX - rect.left, event.clientY - rect.top));
  };

  // Handle keyboard shortcuts on the overlay.
  const onKeydown = (event: KeyboardEvent): void => {
    // Check if the pressed key is Escape, which closes the viewer.
    if (event.key === 'Escape') {
      // Close the viewer and suppress the event.
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === '+' || event.key === '=') {
      // Check if the key is a zoom-in shortcut.
      event.preventDefault();
      event.stopPropagation();
      step(VIEWER_ZOOM_STEP);
    } else if (event.key === '-' || event.key === '_') {
      // Check if the key is a zoom-out shortcut.
      event.preventDefault();
      event.stopPropagation();
      step(1 / VIEWER_ZOOM_STEP);
    } else if (event.key === '0') {
      // Check if the key is the fit shortcut.
      event.preventDefault();
      event.stopPropagation();
      fit();
    } else if (event.key === '1') {
      // Check if the key is the actual-size shortcut.
      event.preventDefault();
      event.stopPropagation();
      actual();
    } else {
      // The key is not a recognised shortcut; leave it untouched for the page.
    }
  };

  // Refit on window resize, but only when the viewer is still in its fitted state.
  const onResize = (): void => {
    // Check if the viewer is still fitted (no manual zoom or pan since the last fit).
    if (fitted) {
      // Refit the diagram to the new window size.
      fit();
    } else {
      // The viewer has been manually adjusted; preserve the user's transform.
    }
  };

  // Close the viewer, detaching it and restoring focus.
  const close = (): void => {
    // Check if the viewer is already closed.
    if (closed) {
      // Already closed; do nothing.
      return;
    } else {
      // The viewer is still open; proceed with teardown.
    }

    // Mark as closed so handlers stop acting on a detached tree.
    closed = true;

    // Remove the resize listener from the window.
    doc.defaultView?.removeEventListener('resize', onResize);

    // Remove the overlay from the DOM.
    overlay.remove();

    // Clear the module reference if this is the current viewer.
    if (current === handle) {
      current = null;
    } else {
      // This handle is not the current viewer; leave the module reference as is.
    }

    // Restore focus to the element that had it before the viewer opened.
    if (
      previousFocus !== null &&
      'focus' in previousFocus &&
      typeof previousFocus.focus === 'function'
    ) {
      // previousFocus is a focusable element; return focus to it.
      (previousFocus as HTMLElement).focus();
    } else {
      // previousFocus is null or not focusable; leave focus where it is.
    }
  };

  // The handle returned to the caller, binding close to this viewer's state.
  const handle: DiagramViewerHandle = {
    element: overlay,
    close,
  };

  // Attach the event listeners.
  toolbar.addEventListener('click', onClick);
  stage.addEventListener('wheel', onWheel, { passive: false });
  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerUp);
  stage.addEventListener('dblclick', onDblClick);
  overlay.addEventListener('keydown', onKeydown);
  doc.defaultView?.addEventListener('resize', onResize);

  // Append the overlay to the document body.
  doc.body.append(overlay);

  // Fit the diagram to the initial view size.
  fit();

  // Focus the overlay so keyboard shortcuts work immediately.
  overlay.focus();

  // Register this viewer as the current one and return the handle.
  current = handle;
  return handle;
}

/**
 * CSS styles for the diagram viewer overlay, stage, image and toolbar.
 *
 * @purpose Defines the visual appearance of the viewer using theme CSS custom properties.
 * @inputs None.
 * @outputs string - A CSS stylesheet string for the viewer.
 * @dataflow style rules → template literal → DIAGRAM_VIEWER_STYLES.
 * @controlflow Compose the stylesheet as a single template literal.
 */
export const DIAGRAM_VIEWER_STYLES: string = `
.kdoc-diagram-viewer {
  position: fixed;
  inset: 0;
  z-index: 2000;
  background: var(--kdoc-color-background, #ffffff);
  color: var(--kdoc-color-text, #24292f);
  outline: none;
}
.kdoc-diagram-viewer-stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
}
.kdoc-diagram-viewer-stage.kdoc-diagram-viewer-panning {
  cursor: grabbing;
}
.kdoc-diagram-viewer-image {
  position: absolute;
  left: 0;
  top: 0;
  max-width: none;
  transform-origin: 0 0;
  user-select: none;
  -webkit-user-select: none;
  pointer-events: none;
}
.kdoc-diagram-viewer-toolbar {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: 10px;
  border: 1px solid var(--kdoc-color-border, #d0d7de);
  background: var(--kdoc-chrome-glass-tint, rgba(255, 255, 255, 0.92));
  color: var(--kdoc-chrome-text, #24292f);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
}
.kdoc-diagram-viewer-button {
  min-width: 32px;
  height: 32px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}
.kdoc-diagram-viewer-button:hover {
  background: rgba(127, 127, 127, 0.18);
}
.kdoc-diagram-viewer-button:focus-visible {
  outline: 2px solid var(--kdoc-color-accent, #0969da);
  outline-offset: 1px;
}
.kdoc-diagram-viewer-scale {
  min-width: 48px;
  text-align: center;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
`;
