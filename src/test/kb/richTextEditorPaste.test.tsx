/**
 * What the writing surface of articles and e-mails
 * (src/components/app/knowledge/RichTextEditor.tsx) does with what it cannot
 * hold, and with a link: a table's rows and cells stay apart, a picture left
 * out is said, and a link with nothing selected brings its address as text.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/react';

const h = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));

import { I18nProvider } from '@/i18n';
import RichTextEditor from '@/components/app/knowledge/RichTextEditor';
import { linkAddress } from '@/components/app/knowledge/pastedHtml';

afterEach(() => { cleanup(); vi.restoreAllMocks(); h.toast.mockReset(); });

async function open(value = '<p></p>') {
  const { container } = render(<I18nProvider><RichTextEditor value={value} onChange={() => {}} /></I18nProvider>);
  await waitFor(() => expect(container.querySelector('.ProseMirror')).not.toBeNull());
  return (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;
}
/** A paste as the browser gives it to the editor. */
function paste(editor: Editor, data: Record<string, string>, files: File[] = []) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) => data[type] ?? '', files, items: [], types: Object.keys(data) } });
  editor.view.dom.dispatchEvent(event);
  return event;
}

describe('a pasted table', () => {
  it('keeps its rows and cells apart, with their links', async () => {
    const editor = await open();
    paste(editor, { 'text/html': '<table><thead><tr><th>شهر</th><th>روز</th></tr></thead><tbody><tr><td><p>تهران</p></td><td>۲</td></tr><tr><td></td><td></td></tr><tr><td><a href="https://example.test/a">قم</a></td><td>۳<br>روز</td></tr></tbody></table>' });
    expect(editor.getText({ blockSeparator: '\n' })).toBe('شهر | روز\nتهران | ۲\nقم | ۳ روز');
    expect(editor.getHTML()).toContain('href="https://example.test/a"');
  });

  it('of a page\'s layout stays the blocks it holds', async () => {
    const editor = await open();
    paste(editor, { 'text/html': '<table><tr><td>Menu</td><td><h2>Prices</h2><ul><li>one</li></ul><table><tr><td>a</td><td>b</td></tr></table></td></tr></table>' });
    expect(editor.getHTML()).toMatch(/<p>Menu<\/p><h2>Prices<\/h2><ul><li><p>one<\/p><\/li><\/ul><p>a \| b<\/p>/);
  });
});

describe('a pasted picture', () => {
  it('is said to be left out, beside the text that came with it', async () => {
    const editor = await open();
    paste(editor, { 'text/html': '<p>before <img src="https://example.test/x.png"> after</p>' });
    expect(editor.getText()).toContain('before');
    expect(h.toast).toHaveBeenCalledWith({ title: 'Pictures are not supported here' });
  });

  it('alone is said and nothing else happens; a spreadsheet\'s picture of its cells is nothing to say', async () => {
    const editor = await open();
    const png = new File(['x'], 'x.png', { type: 'image/png' });
    expect(paste(editor, {}, [png]).defaultPrevented).toBe(true);
    expect(h.toast).toHaveBeenCalledTimes(1);
    paste(editor, { 'text/html': '<table><tr><td>1</td><td>2</td></tr></table>', 'text/plain': '1\t2' }, [png]);
    expect(h.toast).toHaveBeenCalledTimes(1);
    expect(editor.getText()).toBe('1 | 2');
  });
});

describe('a link', () => {
  const ask = (answer: string) => {
    vi.spyOn(window, 'prompt').mockReturnValue(answer);
    fireEvent.click(screen.getByTitle('Link'));
  };

  it('with nothing selected brings its address as its text, and the writing goes on after it', async () => {
    const editor = await open('<p>See this</p>');
    editor.commands.setTextSelection(5); // after the space
    ask('example.test/help');
    expect(editor.getHTML()).toMatch(/<p>See <a [^>]*href="https:\/\/example\.test\/help"[^>]*>example\.test\/help<\/a> this<\/p>/);
    editor.commands.insertContent('now');
    expect(editor.getHTML()).toMatch(/<\/a> nowthis<\/p>/);
  });

  it('goes on the selected words as before', async () => {
    const editor = await open('<p>our help</p>');
    editor.commands.selectAll();
    ask('/help');
    expect(editor.getHTML()).toMatch(/<a [^>]*href="\/help"[^>]*>our help<\/a>/);
  });

  it('in a code block is text', async () => {
    const editor = await open('<pre><code>curl </code></pre>');
    editor.commands.setTextSelection(6);
    ask('https://example.test');
    expect(editor.getText().trim()).toBe('curl https://example.test');
  });

  it('that cannot be one is refused in words', async () => {
    const editor = await open('<p></p>');
    ask('javascript:alert(1)');
    expect(editor.getText()).toBe('');
    expect(h.toast.mock.calls[0][0].title).toBe('This address cannot be used as a link');
  });

  it.each([
    ['https://example.test/a?b=1', 'https://example.test/a?b=1'], ['http://localhost:3000', 'http://localhost:3000'],
    ['example.test:8080/x', 'https://example.test:8080/x'], ['سایت.test/راهنما', 'https://سایت.test/راهنما'],
    ['info@example.test', 'mailto:info@example.test'], ['tel:+982112345678', 'tel:+982112345678'], ['mailto:a@b.test', 'mailto:a@b.test'],
    ['https://', null], ['hello', null], ['two words.test', null], ['ftp://example.test', null], ['data:text/html,x.y', null], ['java\tscript:x.y', null],
  ])('%s stands for %s', (typed, href) => { expect(linkAddress(typed)).toBe(href); });
});
