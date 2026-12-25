/**
 * Bot classification (server/services/botAnalytics/signatures.ts): a person's
 * browser is never a bot, and a bot outside the list keeps its own name.
 */
import { describe, expect, it } from 'vitest';
import { classifyBot, isListedCrawler } from '../../../server/services/botAnalytics/signatures';

describe('a bot outside the list is named by its agent', () => {
  it.each([
    ['PetalBot', 'Mozilla/5.0 (Linux; Android 7.0;) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; PetalBot;+https://webmaster.petalsearch.com/site/petalbot)'],
    ['AdsBot-Google-Mobile', 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36 (compatible; AdsBot-Google-Mobile; +http://www.google.com/mobile/adsbot.html)'],
    ['archive.org_bot', 'Mozilla/5.0 (compatible; archive.org_bot +http://archive.org/details/archive.org_bot)'],
    ['Barkrowler', 'Mozilla/5.0 (compatible; Barkrowler/0.9; +https://babbar.tech/crawler)'],
    ['YandexImages', 'Mozilla/5.0 (compatible; YandexImages/3.0; +http://yandex.com/bots)'],
    ['FooBot', 'Mozilla/5.0 (compatible; Linux x86_64; FooBot/1.0; bot@example.com)'],
    // An agent that opens with its own name keeps it.
    ['AdsBot-Google', 'AdsBot-Google (+http://www.google.com/adsbot.html)'],
    ['ExampleFetcher', 'ExampleFetcher/2.1 (crawler; +https://example.com/about)'],
    ['Unknown bot', 'Mozilla/5.0 (+https://example.com/bot)'],
  ])('%s', (botName, userAgent) => {
    expect(classifyBot(userAgent)).toEqual({ botName, category: 'other' });
  });

  it('an agent of any length is named in one pass', () => {
    const started = performance.now();
    expect(classifyBot(`Mozilla/5.0 ${'a'.repeat(1_000_000)} bot`)?.category).toBe('other');
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("a person's browser is no bot", () => {
  it.each([
    ['a CUBOT phone', 'Mozilla/5.0 (Linux; Android 10; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'],
    ['a CUBOT phone with its model joined on', 'Mozilla/5.0 (Linux; Android 7.0; CUBOT_X18_Plus Build/NRD90M) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/88.0.4324.93 Mobile Safari/537.36'],
    ["Pinterest's app on an iPhone", 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [Pinterest/iOS]'],
    ["Pinterest's app on Android", 'Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 [Pinterest/Android]'],
    ["Sogou's own browser", 'Mozilla/5.0 (Linux; U; Android 11; zh-cn) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/87.0.0.0 Mobile Safari/537.36 SogouSearch Android1.0 SogouMobileBrowser/5.31.3'],
    ['a browser inside WhatsApp', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/2.24.5'],
    ['Chrome', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'],
  ])('%s', (_name, userAgent) => {
    expect(classifyBot(userAgent)).toBeNull();
    expect(isListedCrawler(userAgent)).toBe(false);
  });

  it('a crawler on a CUBOT phone string is still a bot', () => {
    expect(classifyBot('Mozilla/5.0 (Linux; Android 10; CUBOT X30) (compatible; FooBot/1.0)')?.botName).toBe('FooBot');
  });
});

describe('the crawlers of those same companies keep their entry', () => {
  it.each([
    ['Pinterest', 'social', 'Mozilla/5.0 (compatible; Pinterestbot/1.0; +http://www.pinterest.com/bot.html)'],
    ['WhatsApp', 'social', 'WhatsApp/2.23.20.0 A'],
    ['Pinterest', 'social', 'Pinterest/0.2 (+https://www.pinterest.com/bot.html)'],
    ['Sogou', 'search_engine', 'Sogou web spider/4.0(+http://www.sogou.com/docs/help/webmasters.htm#07)'],
    ['Sogou', 'search_engine', 'New-Sogou-Spider/1.0 (compatible; MSIE 5.5; Windows 98)'],
  ])('%s (%s)', (botName, category, userAgent) => {
    expect(classifyBot(userAgent)).toEqual({ botName, category });
  });
});
