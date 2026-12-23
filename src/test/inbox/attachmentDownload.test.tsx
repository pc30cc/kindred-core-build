/**
 * Download on an attachment: the browser is sent to the file only once the
 * server has it to give. When it does not, the panel stays as it is and says
 * so; the server's error answer is never opened in its place.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('@/lib/apiBase', () => ({ API_BASE: 'https://api.example.com' }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: toastSpy }));

const { MessageAttachmentView } = await import('@/components/inbox/MessageAttachmentView');

const opened: string[] = [];
let answer: () => Promise<Response>;
const asked = vi.fn();

beforeEach(() => {
  opened.length = 0;
  toastSpy.mockClear();
  asked.mockClear();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { opened.push(this.href); });
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => { asked(url, init); return answer(); });
  const att = { id: 'att-1', file_name: 'invoice.pdf', mime_type: 'application/pdf', size_bytes: 10, kind: 'file' as const };
  render(<MessageAttachmentView att={att} t={(k: string) => k} isAgent={false} />);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const download = () => act(async () => { fireEvent.click(screen.getByText('invoice.pdf')); });

it('goes to the file when the server has it', async () => {
  answer = async () => new Response('x', { status: 206 });
  await download();
  expect(asked).toHaveBeenCalledWith(expect.stringContaining('/att-1/file'), expect.objectContaining({ credentials: 'include' }));
  expect(opened).toHaveLength(1);
  expect(opened[0]).toContain('/att-1/file?disposition=attachment');
  expect(toastSpy).not.toHaveBeenCalled();
});

it.each([
  ['a file that is gone', async () => new Response('{"error":"storage_object_missing"}', { status: 404 })],
  ['a server that cannot be reached', async () => { throw new TypeError('Failed to fetch'); }],
])('%s leaves the panel where it is and says so', async (_name, reply) => {
  answer = reply as () => Promise<Response>;
  await download();
  expect(opened).toEqual([]);
  expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Could not download the file', variant: 'destructive' }));
});
