// @vitest-environment jsdom
/**
 * @file mermaid-zoom.test.ts
 * @purpose Unit tests for the full-screen zoom button added to the Mermaid diagram node view.
 * @inputs ProseMirror EditorState instances, EditorView instances, DOM events, and mock DiagramRenderer implementations.
 * @outputs Vitest test assertions verifying zoom button visibility lifecycle, openDiagram invocation, last-good-SVG retention, and mousedown interception.
 * @functions
 *   - createTestDoc: Test helper constructing a ProseMirror test document with codeBlock and paragraph nodes.
 *   - createTestView: Test helper mounting an EditorView configured with the code block node view.
 * @dataflow EditorState & EditorView -> MermaidView node view -> DiagramRenderer.render -> zoom button DOM -> click/mousedown events -> openDiagram callback & selection state.
 * @controlflow Vitest describe/it suites executing across fake timers and isolated DOM mounts.
 * @version 1
 * @date 2026-12-01
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import type { Node as ProseMirrorNode } from 'prosemirror-model';
import {
  MERMAID_EDITING_CLASS,
  MERMAID_VIEW_STYLES,
  MERMAID_ZOOM_CLASS,
  createCodeBlockNodeView,
  createMermaidFocusPlugin,
  type CodeBlockViewOptions,
} from './mermaid-view.js';
import { kdocSchema } from './schema.js';
import type { DiagramRenderer } from '../diagrams/mermaid-renderer.js';

/**
 * Constructs a standard ProseMirror test document containing a code block and a following paragraph.
 *
 * @purpose Generates a consistent test document structure matching blueprint specifications.
 * @inputs
 *   - codeText: string - Optional custom text for the code block (defaults to 'graph TD; A-->B').
 *   - paragraphText: string - Optional custom text for the paragraph (defaults to 'after').
 *   - language: string | null - Optional code block language identifier (defaults to 'mermaid').
 * @outputs ProseMirrorNode - The constructed ProseMirror root doc node.
 * @dataflow codeText & paragraphText -> kdocSchema node constructors -> doc node.
 * @controlflow Check text lengths to avoid empty text nodes -> assemble doc with codeBlock and paragraph.
 */
function createTestDoc(
  codeText = 'graph TD; A-->B',
  paragraphText = 'after',
  language: string | null = 'mermaid',
): ProseMirrorNode {
  let codeChildren: ProseMirrorNode[];
  // Check if code text is non-empty, as ProseMirror prohibits empty text nodes.
  if (codeText.length > 0) {
    // Non-empty: create text node child.
    codeChildren = [kdocSchema.text(codeText)];
  } else {
    // Empty: no text node children.
    codeChildren = [];
  }

  let paragraphChildren: ProseMirrorNode[];
  // Check if paragraph text is non-empty.
  if (paragraphText.length > 0) {
    // Non-empty: create text node child.
    paragraphChildren = [kdocSchema.text(paragraphText)];
  } else {
    // Empty: no text node children.
    paragraphChildren = [];
  }

  return kdocSchema.node('doc', null, [
    kdocSchema.node('codeBlock', { language }, codeChildren),
    kdocSchema.node('paragraph', null, paragraphChildren),
  ]);
}

describe('Mermaid zoom button', () => {
  let mount: HTMLDivElement | null = null;
  let view: EditorView | null = null;

  beforeEach(() => {
    // Configure fake timers for deterministic debounce and async testing.
    vi.useFakeTimers();
    // Create mount element and attach to DOM.
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    // Check if view is currently active.
    if (view !== null) {
      // Destroy active view instance to clean up observers and listeners.
      view.destroy();
      view = null;
    } else {
      // No active view instance to destroy.
    }

    // Check if mount element remains in the DOM.
    if (mount !== null) {
      // Detach mount element from document body.
      mount.remove();
      mount = null;
    } else {
      // Mount container is already null.
    }

    // Clean up documentElement theme dataset if modified during test.
    delete document.documentElement.dataset.kdocTheme;
    // Restore real timers after each test.
    vi.useRealTimers();
  });

  /**
   * Helper function creating and mounting an EditorView configured with the code block node view.
   *
   * @purpose Mounts an EditorView with the codeBlock nodeView for testing the zoom button.
   * @inputs
   *   - doc: ProseMirrorNode - Document to initialize state with.
   *   - options: CodeBlockViewOptions - Options for code block node view.
   * @outputs EditorView - Mounted EditorView instance.
   * @dataflow doc & options -> EditorState -> EditorView mounted into DOM container.
   * @controlflow Create EditorState -> instantiate EditorView -> assign to outer view.
   */
  function createTestView(doc: ProseMirrorNode, options: CodeBlockViewOptions, caret?: number): EditorView {
    const state = EditorState.create({
      doc,
      schema: kdocSchema,
      // Check if a caret position was requested; otherwise ProseMirror's default selection applies.
      selection: caret === undefined ? undefined : TextSelection.create(doc, caret),
    });

    // Check whether mount element is present.
    if (mount === null) {
      // Throw error if mount container is absent.
      throw new Error('Test mount container is not initialized.');
    } else {
      // Mount container exists; instantiate EditorView.
      view = new EditorView(mount, {
        // The focus plugin is what adds the editing class, so the selection tests need it.
        state: state.reconfigure({ plugins: [createMermaidFocusPlugin()] }),
        nodeViews: {
          codeBlock: createCodeBlockNodeView(options),
        },
      });
      return view;
    }
  }

  it('exports MERMAID_ZOOM_CLASS with value "kdoc-mermaid-zoom"', () => {
    expect(MERMAID_ZOOM_CLASS).toBe('kdoc-mermaid-zoom');
  });

  it('exports MERMAID_VIEW_STYLES containing the zoom rule and position: relative', () => {
    expect(MERMAID_VIEW_STYLES).toContain('.kdoc-mermaid-zoom');
    expect(MERMAID_VIEW_STYLES).toContain('position: relative');
  });

  it('renders a hidden zoom button and unhides it after the first successful render', async () => {
    const render = vi.fn<DiagramRenderer>().mockResolvedValue({ ok: true, svg: '<svg id="diagram"/>' });
    const doc = createTestDoc('graph TD; A-->B', 'after', 'mermaid');
    createTestView(doc, { render, debounceMs: 10 });

    // Verify the zoom button exists inside the preview with the expected attributes.
    const preview = mount!.querySelector('.kdoc-mermaid-preview') as HTMLDivElement;
    const zoom = preview.querySelector(`button.${MERMAID_ZOOM_CLASS}`) as HTMLButtonElement | null;
    expect(zoom).not.toBeNull();
    expect(zoom!.type).toBe('button');
    expect(zoom!.getAttribute('aria-label')).toBe('Open diagram full screen');
    // The button is hidden until the first successful render completes.
    expect(zoom!.hidden).toBe(true);

    // Advance timers to trigger the initial render.
    await vi.advanceTimersByTimeAsync(0);

    // After a successful render the button is no longer hidden.
    expect(zoom!.hidden).toBe(false);
  });

  it('calls openDiagram with the owner document and the last successful SVG on click', async () => {
    const openDiagram = vi.fn<(doc: Document, svg: string) => void>();
    const render = vi.fn<DiagramRenderer>().mockResolvedValue({ ok: true, svg: '<svg id="diagram-1"/>' });
    const doc = createTestDoc('graph TD; A-->B', 'after', 'mermaid');
    const v = createTestView(doc, { render, debounceMs: 10, openDiagram });

    await vi.advanceTimersByTimeAsync(0);

    const zoom = (mount!.querySelector('.kdoc-mermaid-preview') as HTMLDivElement).querySelector(
      `button.${MERMAID_ZOOM_CLASS}`,
    ) as HTMLButtonElement;

    zoom.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(openDiagram).toHaveBeenCalledTimes(1);
    expect(openDiagram).toHaveBeenCalledWith(v.dom.ownerDocument, '<svg id="diagram-1"/>');
  });

  it('keeps the button visible after a failed render and still passes the last good SVG', async () => {
    const openDiagram = vi.fn<(doc: Document, svg: string) => void>();
    const render = vi.fn<DiagramRenderer>()
      .mockResolvedValueOnce({ ok: true, svg: '<svg id="good"/>' })
      .mockResolvedValueOnce({ ok: false, message: 'Parse error' });
    const doc = createTestDoc('graph TD; A-->B', 'after', 'mermaid');
    const v = createTestView(doc, { render, debounceMs: 10, openDiagram });

    // First successful render makes the button visible.
    await vi.advanceTimersByTimeAsync(0);
    const zoom = (mount!.querySelector('.kdoc-mermaid-preview') as HTMLDivElement).querySelector(
      `button.${MERMAID_ZOOM_CLASS}`,
    ) as HTMLButtonElement;
    expect(zoom!.hidden).toBe(false);

    // A later failed render must not hide the button.
    v.dispatch(v.state.tr.insertText('A', 3));
    await vi.advanceTimersByTimeAsync(10);
    expect(zoom!.hidden).toBe(false);

    // Clicking still passes the last good SVG.
    zoom.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(openDiagram).toHaveBeenCalledTimes(1);
    expect(openDiagram).toHaveBeenCalledWith(v.dom.ownerDocument, '<svg id="good"/>');
  });

  it('keeps the button hidden and does not call openDiagram when the first render fails', async () => {
    const openDiagram = vi.fn<(doc: Document, svg: string) => void>();
    const render = vi.fn<DiagramRenderer>().mockResolvedValue({ ok: false, message: 'Parse error' });
    const doc = createTestDoc('graph TD; A-->B', 'after', 'mermaid');
    createTestView(doc, { render, debounceMs: 10, openDiagram });

    await vi.advanceTimersByTimeAsync(0);

    const zoom = (mount!.querySelector('.kdoc-mermaid-preview') as HTMLDivElement).querySelector(
      `button.${MERMAID_ZOOM_CLASS}`,
    ) as HTMLButtonElement;
    // The button stays hidden before any successful render.
    expect(zoom!.hidden).toBe(true);

    // Clicking a hidden button must not invoke openDiagram.
    zoom.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(openDiagram).not.toHaveBeenCalled();
  });

  it('does not move the selection into the block and prevents default on zoom mousedown', async () => {
    const render = vi.fn<DiagramRenderer>().mockResolvedValue({ ok: true, svg: '<svg id="diagram"/>' });
    const doc = createTestDoc('graph TD; A-->B', 'after', 'mermaid');
    const v = createTestView(doc, { render, debounceMs: 10 }, 21);

    await vi.advanceTimersByTimeAsync(0);
    expect(v.state.selection.from).toBe(21);

    const zoom = (mount!.querySelector('.kdoc-mermaid-preview') as HTMLDivElement).querySelector(
      `button.${MERMAID_ZOOM_CLASS}`,
    ) as HTMLButtonElement;

    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    zoom.dispatchEvent(event);

    // The block must not gain the editing class and the selection must not move.
    const dom = mount!.querySelector('.kdoc-mermaid') as HTMLDivElement;
    expect(dom.classList.contains(MERMAID_EDITING_CLASS)).toBe(false);
    expect(v.state.selection.from).toBe(21);
    // The mousedown must be prevented so ProseMirror does not treat it as a focus.
    expect(event.defaultPrevented).toBe(true);
  });

  it('adds the editing class on preview mousedown (control)', async () => {
    const render = vi.fn<DiagramRenderer>().mockResolvedValue({ ok: true, svg: '<svg id="diagram"/>' });
    const doc = createTestDoc('graph TD; A-->B', 'after', 'mermaid');
    const v = createTestView(doc, { render, debounceMs: 10 }, 21);

    await vi.advanceTimersByTimeAsync(0);
    expect(v.state.selection.from).toBe(21);

    const preview = mount!.querySelector('.kdoc-mermaid-preview') as HTMLDivElement;
    preview.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));

    const dom = mount!.querySelector('.kdoc-mermaid') as HTMLDivElement;
    expect(dom.classList.contains(MERMAID_EDITING_CLASS)).toBe(true);
    expect(v.state.selection.from).toBe(1);
  });
});
