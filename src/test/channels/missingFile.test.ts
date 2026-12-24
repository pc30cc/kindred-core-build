/**
 * A customer's file that did not come is told with its name and one reason in
 * words (shared/channels/missingFile.ts), in each of the panel's languages.
 */
import { describe, expect, it } from 'vitest';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { missingFileLine, missingFiles, missingFilesText } from '../../../shared/channels/missingFile';

type Dict = Record<string, unknown>;
const words = (dict: unknown) => (key: string) => key.split('.').reduce<unknown>((at, part) => (at as Dict)?.[part], dict) as string;

const failed = (error: string, extra: Dict = {}) => ({ fileId: 'f', kind: 'document', status: 'failed', error, ...extra });
const only = (error: string, extra: Dict = {}, channel = 'telegram') => missingFiles({ channel, attachments: [failed(error, extra)] })[0];

describe('the files that did not come', () => {
  it.each([
    ['mime_type_not_allowed:application/zip', {}, 'kind', null],
    ['file_too_large', { limitMb: 25 }, 'size', 25],
    // Stored before the limit was kept with it.
    ['file_too_large', {}, 'size', null],
    ['WhatsApp media exceeds allowed size', {}, 'size', null],
    ['Limit reached: storage_mb', {}, 'storage', null],
    ['storage_mb: Feature not available on your current plan', {}, 'storage', null],
    ['bot_api_404', {}, 'fetch', null],
    ['', {}, 'fetch', null],
  ])('%s %o: %s', (error, extra, reason, limit_mb) => {
    expect(only(error, extra)).toEqual({ name: null, kind: 'file', reason, limit_mb });
  });

  it('Telegram itself hands over files up to 20 MB', () => {
    expect(only('Bad Request: file is too big')).toMatchObject({ reason: 'size', limit_mb: 20 });
    expect(only('Bad Request: file is too big', {}, 'bale')).toMatchObject({ reason: 'size', limit_mb: null });
  });

  it('one that came, or is on its way, is not among them', () => {
    expect(missingFiles({ attachments: [{ kind: 'photo', status: 'stored' }, { kind: 'voice', status: 'pending' }, failed('x', { kind: 'photo', fileName: ' a.jpg ' })] }))
      .toEqual([{ name: 'a.jpg', kind: 'image', reason: 'fetch', limit_mb: null }]);
    for (const metadata of [null, undefined, {}, { attachments: 'x' }, { attachments: [null, 3] }]) expect(missingFiles(metadata)).toEqual([]);
  });
});

describe('its words', () => {
  const report = only('file_too_large', { limitMb: 25, fileName: 'report.docx' });
  const photo = only('gone', { kind: 'photo' });

  it('are a sentence per file that begins in the reader\'s own script', () => {
    expect(missingFilesText([report, photo], words(en), 'en'))
      .toBe('The file “report.docx” did not arrive: the file is too large (up to 25 MB)\nPhoto did not arrive: it could not be fetched from the messenger');
    expect(missingFilesText([report, photo], words(fa), 'fa'))
      .toBe('فایل «report.docx» نرسید: حجم فایل زیاد است (حداکثر ۲۵ مگابایت)\nعکس نرسید: دریافت آن از پیام‌رسان ممکن نشد');
    expect(missingFilesText([report], words(tr), 'tr')).toBe('Dosya ulaşmadı (“report.docx”): dosya çok büyük (en fazla 25 MB)');
  });

  it('exist for every reason and kind in the three languages, with nothing left open', () => {
    for (const [locale, dict] of Object.entries({ en, fa, tr })) {
      for (const kind of ['image', 'audio', 'video', 'file'] as const) {
        for (const reason of ['kind', 'size', 'storage', 'fetch'] as const) {
          for (const file of [{ name: null, kind, reason, limit_mb: null }, { name: 'a {reason}', kind, reason, limit_mb: 5 }]) {
            const text = `${missingFilesText([file], words(dict), locale)} ${missingFileLine(file, words(dict), locale)}`;
            expect(text, `${locale} ${kind} ${reason}`).not.toMatch(/undefined|missingFile|\{(name|limit)\}/);
          }
        }
      }
    }
  });
});
