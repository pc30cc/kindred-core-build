/**
 * Settings → General → the workspace's logo: an SVG is drawn to a PNG in the
 * browser and uploaded as one (src/lib/brandRaster.ts, prepareWorkspaceLogo).
 * The logo's readers (the widget, e-mails, the native apps) do not all draw
 * an SVG, and the stored file's type comes from its name. Any other image is
 * uploaded as it is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uploadWorkspaceIcon } from '@/lib/account-api';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100"/></svg>';
const PNG = Buffer.from('png drawn by the canvas').toString('base64');

let drawn: Array<{ width: number; height: number }>;
let sent: Array<Record<string, unknown>>;

/** The browser's decoder: an SVG's own size is the one its root was given. */
class FakeImage {
  naturalWidth = 200;
  naturalHeight = 100;
  decoding = '';
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_url: string) { queueMicrotask(() => this.onload?.()); }
}

const file = (content: string, name: string, type: string): File => {
  const bytes = new TextEncoder().encode(content);
  return Object.assign(new File([bytes], name, { type }), {
    text: async () => content,
    arrayBuffer: async () => bytes.buffer,
  });
};

beforeEach(() => {
  drawn = [];
  sent = [];
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ success: true, url: 'u', fileKey: 'k' }), { status: 200 });
  });
  Object.assign(URL, { createObjectURL: () => 'blob:logo', revokeObjectURL: () => undefined });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => undefined } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
    drawn.push({ width: this.width, height: this.height });
    return `data:image/png;base64,${PNG}`;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('uploadWorkspaceIcon', () => {
  it('uploads an SVG as a PNG at its own proportions', async () => {
    await uploadWorkspaceIcon('ws-1', file(SVG, 'Logo.SVG', 'image/svg+xml'));
    expect(drawn).toEqual([{ width: 512, height: 256 }]);
    expect(sent).toEqual([{ workspaceId: 'ws-1', data: PNG, contentType: 'image/png', fileName: 'Logo.png' }]);
  });

  it('uploads any other image as it is', async () => {
    await uploadWorkspaceIcon('ws-1', file('jpeg bytes', 'logo.jpg', 'image/jpeg'));
    expect(drawn).toEqual([]);
    expect(sent).toEqual([{
      workspaceId: 'ws-1', data: Buffer.from('jpeg bytes').toString('base64'), contentType: 'image/jpeg', fileName: 'logo.jpg',
    }]);
  });

  it('uploads nothing when the SVG cannot be drawn', async () => {
    await expect(uploadWorkspaceIcon('ws-1', file('<svg xmlns="http://www.w3.org/2000/svg"/>', 'x.svg', 'image/svg+xml'))).rejects.toThrow();
    expect(sent).toEqual([]);
  });
});
