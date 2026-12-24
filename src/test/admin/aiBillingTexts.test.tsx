/**
 * Super Admin → Finance → AI in words: a refused price, rate or multiplier
 * names the fields it is about, and every kind of AI use the server bills has
 * a name in the runs list (one without is shown as it is stored).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ isIran: false, edition: 'international' }) }));

import AiBillingPage from '@/pages/admin/AiBillingPage';

let refusal: Record<string, unknown>;
beforeEach(() => {
  toast.error.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace('/api/ai-billing', '');
    if (init?.method === 'POST') return { ok: false, status: 400, json: async () => refusal };
    const body = path === '/admin/pricing' ? { rateCards: [], sellPolicies: [], exchangeRates: [] }
      : path.startsWith('/admin/runs') ? { runs: [{ id: 'r1', entry_point: 'agent_reply_now' }, { id: 'r2', entry_point: 'a_new_kind' }] } : {};
    return { ok: true, status: 200, json: async () => body };
  }));
});
afterEach(() => vi.unstubAllGlobals());

const show = () => render(<I18nProvider initialLocale="en" initialTranslations={en}><AiBillingPage /></I18nProvider>);

describe('a refused publish', () => {
  it.each([
    [{ error: 'invalid_input', fields: { modelKey: ['Too long'] } }, en.aiBilling.model],
    [{ error: 'invalid_price' }, `${en.aiBilling.inputPerMillion}, ${en.aiBilling.outputPerMillion}`],
  ])('names its fields: %j', async (answer, names) => {
    refusal = answer;
    show();
    fireEvent.change(await screen.findByLabelText(en.aiBilling.provider), { target: { value: 'openai' } });
    fireEvent.change(screen.getByLabelText(en.aiBilling.model), { target: { value: 'm' } });
    fireEvent.click(screen.getAllByRole('button', { name: en.aiBilling.publish }).at(-1)!);
    await waitFor(() => expect(toast.error.mock.calls[0]?.[0]).toBe(en.aiBilling.checkFields.replace('{{fields}}', names)));
  });
});

describe("a run's kind of AI use", () => {
  it('has its name, or its stored one', async () => {
    show();
    const tab = await screen.findByRole('tab', { name: new RegExp(en.aiBilling.runs) });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.focus(tab);
    expect(await screen.findByText(en.aiBilling.entryPoints.agent_reply_now)).toBeInTheDocument();
    expect(screen.getByText('a_new_kind')).toBeInTheDocument();
  });

  it('is named in every language for all the server bills', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : files(path);
      return /(?<!\.test)\.ts$/.test(entry.name) ? [path] : [];
    });
    const billed = new Set(files(resolve(process.cwd(), 'server')).flatMap((file) => readFileSync(file, 'utf8').split('\n')
      .filter((line) => /\bentryPoint: /.test(line))
      .flatMap((line) => [...line.slice(line.indexOf('entryPoint: ')).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]))));
    expect(billed).toContain('agent_reply_now');
    for (const texts of [en, fa, tr]) {
      expect([...billed].filter((kind) => !(kind in texts.aiBilling.entryPoints))).toEqual([]);
    }
  });
});
