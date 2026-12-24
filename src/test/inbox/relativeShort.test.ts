/** The notes' and the timeline's short times are in the panel's language. */
import { afterEach, expect, it } from 'vitest';
import { formatRelativeShort } from '@/components/inbox/relativeTime';
import { setAppDateLocale } from '@/lib/date';

afterEach(() => setAppDateLocale('en'));
const ago = (seconds: number) => formatRelativeShort(new Date(Date.now() - seconds * 1000).toISOString());

it.each([
  ['en', ['now', '1m ago', '5m ago', '2h ago', 'yesterday']],
  ['fa', ['اکنون', '۱ دقیقه پیش', '۵ دقیقه پیش', '۲ ساعت پیش', 'دیروز']],
  ['tr', ['şimdi', '1 dk. önce', '5 dk. önce', '2 sa. önce', 'dün']],
] as const)('%s', (locale, texts) => {
  setAppDateLocale(locale);
  expect([5, 50, 330, 7300, 86400 * 1.5].map(ago)).toEqual(texts);
});
