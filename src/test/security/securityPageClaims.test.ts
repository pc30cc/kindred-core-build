// @vitest-environment node
/**
 * Super Admin → Security → configuration states what the server does: the
 * limits it lists are the limiters' own (read from their RateLimit-Limit
 * header), in every language. No sign-in asks for a captcha, so neither the
 * brute-force check nor the page says one is needed.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import express, { type RequestHandler } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({ from: () => ({ insert: async () => ({ error: null }) }) }),
}));

const sec = await import('../../../server/middleware/security.js');
const { authSecurityRouter } = await import('../../../server/routes/auth.js');

type Limit = 'authLimit' | 'emailLimit' | 'widgetLimit' | 'visitorLimit' | 'adminLimit';
const limiters: Record<Limit, RequestHandler> = {
  authLimit: sec.authRateLimiter,
  emailLimit: sec.emailRateLimiter,
  widgetLimit: sec.widgetRateLimiter,
  visitorLimit: sec.visitorRateLimiter,
  adminLimit: sec.adminRateLimiter,
};

const app = express();
for (const [name, limiter] of Object.entries(limiters)) app.get(`/${name}`, limiter, (_req, res) => { res.end(); });
app.use('/api/auth', express.json(), authSecurityRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });
const url = (path: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;

/** The first number of a text, Persian digits and thousands separators read. */
const firstNumber = (text: string) => Number(
  text.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/(\d)[.,٬](\d{3})/g, '$1$2').match(/\d+/)?.[0],
);

describe('the limits on the Security page', () => {
  it.each(Object.keys(limiters) as Limit[])('%s is what the server applies, per IP, in every language', async (name) => {
    const applied = Number((await fetch(url(`/${name}`))).headers.get('ratelimit-limit'));
    expect(applied).toBeGreaterThan(0);
    for (const locale of [en, fa, tr]) {
      const text = locale.admin.security.config[name];
      expect(firstNumber(text)).toBe(applied);
      expect(text).toContain('IP');
    }
  });
});

describe('no captcha at sign-in', () => {
  it('the brute-force check never asks for one, locked or not', async () => {
    const check = async (email: string) => (await fetch(url('/api/auth/check-brute-force'), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }),
    })).json();
    for (let i = 0; i < 5; i++) {
      for (const ip of ['127.0.0.1', '::ffff:127.0.0.1']) sec.recordLoginAttempt({ ip } as never, 'locked@example.com', false);
    }
    expect(await check('locked@example.com')).toMatchObject({ blocked: true, requiresCaptcha: false });
    expect(await check('fresh@example.com')).toMatchObject({ blocked: false, requiresCaptcha: false });
  });

  it('the configuration on the page does not claim one', () => {
    for (const locale of [en, fa, tr]) {
      expect(JSON.stringify(locale.admin.security.config)).not.toMatch(/captcha|کپچا/i);
    }
    expect(readFileSync('src/pages/admin/SecurityPage.tsx', 'utf8')).not.toMatch(/recaptcha|captcha_provider/i);
  });
});
