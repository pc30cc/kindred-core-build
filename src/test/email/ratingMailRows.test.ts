// @vitest-environment node
/**
 * The rating reminder's words are written once (shared/ratingMailWords.ts):
 * the rows migration 465 gives a database are those, they name the workspace
 * and the site and nothing else, and no language is a copy of another
 * (docs/visitor-widget/P6.md §9.2).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RATING_MAIL_SLUG, RATING_MAIL_WORDS, ratingMailTemplateRow } from '../../../shared/ratingMailWords';
import { VISITOR_MAIL_WORDS } from '../../../shared/visitorMailWords';

const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/465_visitor_chat_controls.sql'), 'utf8').replace(/\s*\n\s*/g, ' ');
/** A text as the migrations write it: quoted, its empty lines as chr(10)||chr(10). */
const literal = (text: string) => text.split('\n\n').map((part) => `'${part.replace(/'/g, "''")}'`).join(' || chr(10) || chr(10) || ');

describe('the rating reminder', () => {
  it.each(['en', 'fa', 'tr'] as const)('%s: migration 465 says the table\'s words, and nothing about the chat', (id) => {
    const row = ratingMailTemplateRow(RATING_MAIL_WORDS[id]);
    expect(SQL).toContain(`('${RATING_MAIL_SLUG}', '${id}', ${literal(row.subject)}, ${literal(row.html)}, ${literal(row.text)})`);
    expect([...new Set(`${row.subject}${row.html}${row.text}`.match(/\{\w+\}/g))].sort()).toEqual(['{action_url}', '{site}', '{workspace}']);
    if (id === 'fa') expect(Object.values(RATING_MAIL_WORDS.fa).join('')).not.toMatch(/[يك]/);
  });

  it('has the same words in every language, each written for itself', () => {
    const keys = Object.keys(RATING_MAIL_WORDS.en);
    for (const id of ['fa', 'tr'] as const) {
      expect(Object.keys(RATING_MAIL_WORDS[id])).toEqual(keys);
      for (const key of keys as Array<keyof typeof RATING_MAIL_WORDS.en>) expect(RATING_MAIL_WORDS[id][key], `${id} ${key}`).not.toBe(RATING_MAIL_WORDS.en[key]);
    }
    // Its "stop" page is about both mails, so it does not say the reply mail's words.
    expect(RATING_MAIL_WORDS.en.pageQuestion).not.toBe(VISITOR_MAIL_WORDS.en.pageQuestion);
  });
});
