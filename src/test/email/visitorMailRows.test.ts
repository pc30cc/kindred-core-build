// @vitest-environment node
/**
 * The reply e-mail's words are written once per language
 * (shared/visitorMailWords.ts and the packs' `mail` section): the templates
 * migrations 310 and 461e give a new database, and the words the footer and
 * the "stop" page use, are those (docs/visitor-widget/P2E.md §8).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { VISITOR_MAIL_WORDS, visitorReplyTemplateRow, type VisitorMailWords } from '../../../shared/visitorMailWords';
import { VISITOR_LANGUAGES, isPackLanguage } from '../../../shared/visitorLanguages';
import { visitorMailFooter, visitorMailWords } from '../../../server/services/visitorMailLanguage';
import { visitorPackWords } from '../../../server/services/widget/visitorLanguages';

const sql = (file: string) => readFileSync(resolve(process.cwd(), 'database/migrations', file), 'utf8');
/** A text as the migrations write it: quoted, its empty lines as chr(10)||chr(10). */
const literal = (text: string) => text.split('\n\n').map((part) => `'${part.replace(/'/g, "''")}'`).join(' || chr(10) || chr(10) || ');
const rowIn = (file: string, id: string, words: VisitorMailWords, rtl = false) => {
  const row = visitorReplyTemplateRow(words, rtl);
  const written = [`('visitor_reply_notice', '${id}'`, row.subject, row.html, row.text].map((t, i) => (i ? literal(t) : t));
  const text = sql(file).replace(/\s*\n\s*/g, ' ');
  expect(text, id).toContain(`${written[0]}, ${written.slice(1).join(', ')})`);
};

describe('the reply e-mail in every visitor language', () => {
  it.each(['en', 'fa', 'tr'] as const)('%s: migration 310, the footer and the page say the table\'s words', (id) => {
    const words = VISITOR_MAIL_WORDS[id];
    rowIn('310_visitor_reply_email.sql', id, words);
    expect(visitorMailWords(id)).toEqual(words);
    expect(visitorMailFooter(id, 'acme.io', 'https://api.test/stop').text)
      .toBe(`${words.why.replace('{site}', 'acme.io')}\n${words.stop}: https://api.test/stop`);
  });

  it.each(VISITOR_LANGUAGES.filter((l) => isPackLanguage(l.id)).map((l) => [l.id, l.dir] as const))('%s: migration 461e says the pack\'s words', (id, dir) => {
    const words = visitorPackWords(id, 'mail') as unknown as VisitorMailWords;
    rowIn('461e_multilingual_ai_and_visitor_mail.sql', id, words, dir === 'rtl');
    // The placeholders of the template (templateCatalog.ts), and nothing a visitor typed.
    const row = visitorReplyTemplateRow(words, dir === 'rtl');
    const used = new Set(`${row.subject}${row.html}${row.text}`.match(/\{\w+\}/g));
    expect([...used].sort()).toEqual(['{action_url}', '{site}', '{workspace}']);
    expect(row.text).toContain('{action_url}');
    expect(row.html.includes('<bdi>{site}</bdi>')).toBe(dir === 'rtl');
    expect(row.html.includes('<bdi>{workspace}</bdi>')).toBe(dir === 'rtl');
  });
});
