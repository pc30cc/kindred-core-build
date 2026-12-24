/**
 * A visit's channel (server/services/webAnalytics/channels.ts): a referrer
 * counts by the site it belongs to, a campaign's source by its name.
 */
import { describe, expect, it } from 'vitest';
import { classifyChannel } from '../../../server/services/webAnalytics/channels';

const from = (referrer: string) => classifyChannel({ referrer, utmSource: null, utmMedium: null });
const campaign = (utmSource: string | null, utmMedium: string) => classifyChannel({ referrer: null, utmSource, utmMedium });

describe('a referrer counts by its own site', () => {
  it.each([
    'https://www.google.com/', 'https://google.co.uk/', 'https://www.google.com.tr/', 'https://images.google.de/',
    'android-app://com.google.android.googlequicksearchbox/',
    'https://www.bing.com/', 'https://cn.bing.com/', 'https://duckduckgo.com/', 'https://m.baidu.com/',
    'https://search.yahoo.com/', 'https://uk.search.yahoo.com/', 'https://r.search.yahoo.com/', 'https://search.yahoo.co.jp/', 'https://yahoo.com/',
    'https://yandex.ru/', 'https://yandex.com.tr/', 'https://m.yandex.ru/', 'https://ya.ru/',
    'https://www.ecosia.org/', 'https://www.startpage.com/', 'https://www.ask.com/',
  ])('%s is a search', (referrer) => {
    expect(from(referrer)).toBe('organic_search');
  });

  it.each([
    'https://t.co/abc', 'https://x.com/', 'https://l.facebook.com/l.php', 'https://m.facebook.com/', 'https://l.instagram.com/',
    'https://www.linkedin.com/', 'https://out.reddit.com/', 'https://m.youtube.com/', 'https://www.tiktok.com/',
    'https://www.pinterest.com/', 'https://tr.pinterest.com/', 'https://www.pinterest.co.uk/', 'https://web.telegram.org/', 'https://t.me/shop',
    'https://web.whatsapp.com/', 'https://www.snapchat.com/', 'https://twitter.com/', 'https://fb.com/',
  ])('%s is a social network', (referrer) => {
    expect(from(referrer)).toBe('organic_social');
  });

  it.each([
    // Names that only contain another site's.
    'https://chatgpt.com/', 'https://chat.openai.com/', 'https://www.microsoft.com/', 'https://www.producthunt.com/', 'https://www.walmart.com/',
    'https://www.netflix.com/', 'https://www.fedex.com/', 'https://support.wix.com/', 'https://flask.com/', 'https://notgoogle.com/', 'https://google.example.com/',
    // A search company's other services.
    'https://mail.google.com/', 'https://docs.google.com/', 'https://accounts.google.com/', 'https://drive.google.com/', 'https://gemini.google.com/',
    'https://mail.yahoo.com/', 'https://mail.yandex.ru/', 'android-app://com.google.android.gm/',
  ])('%s is a referral', (referrer) => {
    expect(from(referrer)).toBe('referral');
  });

  it('no referrer is a direct visit', () => {
    expect(classifyChannel({ referrer: null, utmSource: null, utmMedium: null })).toBe('direct');
  });
});

describe('a paid campaign', () => {
  it.each([
    ['instagram', 'paid_social'], ['facebook', 'cpc'], ['Facebook', 'CPC'], ['fb', 'ppc'], ['ig', 'paid'], ['linkedin', 'cpc'], ['x', 'cpc'],
    ['tiktok', 'paid'], ['telegram', 'cpc'], ['pinterest', 'cpc'], ['facebook_ads', 'cpc'], ['instagram-story', 'cpc'],
    ['facebook.com', 'cpc'], ['m.facebook.com', 'cpc'], ['t.me', 'cpc'], ['www.pinterest.de', 'cpc'], ['https://www.instagram.com/shop', 'cpc'],
  ])('of a social network (%s, %s) is paid social', (source, medium) => {
    expect(campaign(source, medium)).toBe('paid_social');
  });

  it.each(['paid_social', 'paid-social', 'paid social', 'paidsocial', 'social-paid', 'social_paid'])('whose medium says so (%s) is paid social from any source', (medium) => {
    expect(campaign('spring_sale', medium)).toBe('paid_social');
    expect(campaign(null, medium)).toBe('paid_social');
  });

  it.each([
    ['google', 'cpc'], ['bing', 'ppc'], ['yandex', 'paid_search'], ['netflix.com', 'cpc'], ['xing', 'cpc'], ['fbi-news', 'cpc'], ['', 'cpc'],
  ])('of anything else (%s, %s) is paid search', (source, medium) => {
    expect(campaign(source, medium)).toBe('paid_search');
  });
});

it('the other mediums keep their channel', () => {
  expect(campaign('list', 'email')).toBe('email');
  expect(campaign('list', 'newsletter')).toBe('email');
  expect(campaign('instagram', 'social')).toBe('organic_social');
});
