/**
 * A link inside the writing surface of articles and e-mails
 * (src/components/app/knowledge/RichTextEditor.tsx) is text being edited: a
 * click puts the cursor in it and opens nothing. Each extension is loaded
 * once: StarterKit brings its own Link and Underline, with a Link that opens
 * on a click.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import RichTextEditor from '@/components/app/knowledge/RichTextEditor';

afterEach(() => vi.restoreAllMocks());

describe('the rich text editor', () => {
  it('opens no link on a click, and loads each extension once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { container } = render(<RichTextEditor value={'<p><a href="https://example.test/page">read more</a> <u>now</u></p>'} onChange={() => {}} />);
    await waitFor(() => expect(container.querySelector('.ProseMirror a')).not.toBeNull());
    const link = container.querySelector('.ProseMirror a') as HTMLAnchorElement;
    const { view, extensionManager } = (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;

    const click = new MouseEvent('click', { bubbles: true, button: 0 });
    Object.defineProperty(click, 'target', { value: link });
    view.someProp('handleClick', (handle) => handle(view, 2, click));
    expect(open).not.toHaveBeenCalled();

    const names = extensionManager.extensions.map((e) => e.name);
    expect(names.filter((n) => n === 'link' || n === 'underline').sort()).toEqual(['link', 'underline']);
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/Duplicate extension/);
    // Both still write what they wrote.
    expect(container.querySelector('.ProseMirror u')?.textContent).toBe('now');
  });
});
