/**
 * Who an internal note names (server/services/noteMentions.ts): a member's
 * full name, or an @ and their first name, as people type them in Persian,
 * English and Turkish; never a first name on its own.
 */
import { describe, expect, it } from 'vitest';
import { mentionedMembers } from '../../../server/services/noteMentions';

const TEAM = [
  { id: 'ali-r', name: 'Ali Rezaei' },
  { id: 'ali-a', name: 'علی احمدی' },
  { id: 'ali-k', name: 'Ali Kaya' },
  { id: 'isil', name: 'Işıl Şahin' },
  { id: 'reza', name: 'سید محمّد رضا کریمی' },
  { id: 'omid', name: 'امید' },
  { id: 'dot', name: 'J. (Jo) O\'Neil' },
  { id: 'none', name: null },
  { id: 'blank', name: '  ' },
];
const named = (text: string) => mentionedMembers(text, TEAM);

describe('the members a note names', () => {
  it.each<[string, string[]]>([
    ['Ali Rezaei should call back', ['ali-r']],
    ['ask ali  rezaei, please', ['ali-r']],
    ['@Ali Rezaei: refund approved', ['ali-r']],
    ['@ali can one of you check?', ['ali-r', 'ali-k']],
    ['@Ali Rezaei and @ali', ['ali-r', 'ali-k']],
    ['از علي احمدي بپرسید', ['ali-a']],
    ['@علی لطفاً پیگیری کن', ['ali-a']],
    ['@IŞIL bakar mısın', ['isil']],
    ['Isil Sahin baksın', ['isil']],
    ['سید محمد رضا كريمي در جریان است', ['reza']],
    ['@امید', ['omid']],
    ['(@J. (Jo) O\'Neil)', ['dot']],
    ['Ali Rezaei، علی احمدی', ['ali-r', 'ali-a']],
  ])('%j', (text, expected) => {
    expect(named(text)).toEqual(expected);
  });

  it.each([
    'Ali called again about his order',
    'امیدواریم حل شود، امید داریم',
    'Alina Rezaeian paid',
    '@alina',
    'mail them at info@ali.example',
    '',
    '@',
  ])('names nobody: %j', (text) => {
    expect(named(text)).toEqual([]);
  });
});
