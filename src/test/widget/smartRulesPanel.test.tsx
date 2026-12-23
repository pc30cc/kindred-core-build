/**
 * The panel's smart actions (Widget page, src/components/app/widget/smart):
 *
 *   - a language of a message exists once something is written in it: looking
 *     at its tab adds nothing, and a language emptied again is gone, so
 *     neither keeps the rule from being published;
 *   - only variables the visitor's page fills are offered;
 *   - duplicating or removing a rule and changing an AI nudge setting say
 *     when they failed.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';

const h = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/i18n', async () => {
  const dict = (await import('@/i18n/locales/en')).default as unknown;
  const t = (k: string) => {
    const v = k.split('.').reduce<unknown>((o, part) => (o as Record<string, unknown> | undefined)?.[part], dict);
    return typeof v === 'string' ? v : k;
  };
  return { useTranslation: () => ({ t, locale: 'en', dir: 'ltr' }) };
});
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));
vi.mock('@/components/app/widget/smart/SmartRulePreviewStudio', () => ({ SmartRulePreviewStudio: () => null }));

import { SmartRuleEditor } from '@/components/app/widget/smart/SmartRuleEditor';
import { SmartRulesTab } from '@/components/app/widget/smart/SmartRulesTab';
import { SMART_VARIABLES, createEmptySmartRule, type SmartRuleDraft } from '@/lib/widget/smartRules';

const LOCALES = { en: 'English', fa: 'Persian', tr: 'Turkish' };
const ready = (locales: Record<string, { title: string; body: string; cta_label: string }> = {}): SmartRuleDraft => {
  const rule = createEmptySmartRule('en', 'UTC');
  return {
    ...rule,
    name: 'Pricing help',
    content_config: { default_locale: 'en', locales: { en: { title: '', body: 'Need help?', cta_label: '' }, ...locales } },
  };
};

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => h.toast.mockClear());
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the languages of a message', () => {
  let current: SmartRuleDraft;
  function Editor({ initial }: { initial: SmartRuleDraft }) {
    const [value, setValue] = useState(initial);
    current = value;
    return <SmartRuleEditor value={value} locales={['en', 'fa', 'tr']} localeLabels={LOCALES} onChange={setValue} onCancel={() => {}} onSave={() => {}} />;
  }
  const step = (name: RegExp) => fireEvent.click(screen.getAllByRole('button', { name })[0]);
  const body = () => screen.getAllByRole('textbox').find((el) => el.tagName === 'TEXTAREA') as HTMLTextAreaElement;
  const publish = () => { step(/^5/); return screen.getByRole('button', { name: /publish/i }) as HTMLButtonElement; };

  it('looking at another language adds nothing, and the rule can still be published', () => {
    render(<Editor initial={ready()} />);
    step(/^3/);
    fireEvent.click(screen.getByRole('button', { name: 'Persian' }));
    expect(body().value).toBe('');
    expect(Object.keys(current.content_config.locales)).toEqual(['en']);
    expect(publish().disabled).toBe(false);
  });

  it('one written in is there, one emptied again is gone', () => {
    render(<Editor initial={ready()} />);
    step(/^3/);
    fireEvent.click(screen.getByRole('button', { name: 'Persian' }));
    fireEvent.change(body(), { target: { value: 'کمک' } });
    expect(current.content_config.locales.fa).toMatchObject({ body: 'کمک' });
    expect(body().value).toBe('کمک');
    fireEvent.change(body(), { target: { value: '' } });
    expect(Object.keys(current.content_config.locales)).toEqual(['en']);
    expect(publish().disabled).toBe(false);
  });

  it('the rule\'s own language stays, and is still required', () => {
    render(<Editor initial={ready()} />);
    step(/^3/);
    fireEvent.change(body(), { target: { value: '' } });
    expect(Object.keys(current.content_config.locales)).toEqual(['en']);
    expect(publish().disabled).toBe(true);
  });
});

describe('the variables offered', () => {
  it('are the ones the visitor\'s page fills', () => {
    const client = readFileSync('src/lib/widget/smartClient.js', 'utf8');
    for (const name of SMART_VARIABLES) expect(client, name).toContain(`"${name}":`);
  });
});

describe('an action that fails', () => {
  const rule = { ...ready({ fa: { title: '', body: '', cta_label: '' } }), id: '11111111-1111-4111-8111-111111111111', workspace_id: '22222222-2222-4222-8222-222222222222' };
  const settings = {
    enabled: true, mode: 'balanced', include_paths: [], exclude_paths: [], guidance: null, use_kb: true, use_journey: true,
    use_returning_visitor: true, max_per_session: 2, cooldown_seconds: 60, stop_after_dismiss: true, stop_after_widget_open: true,
    stop_after_conversation: true, mobile_enabled: true,
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  const open = () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method) return json({ error: 'forbidden' }, 403);
      if (/ai-nudge-settings\/stats/.test(url)) return json({ error: 'unavailable' }, 503);
      if (/ai-nudge-settings/.test(url)) return json({ settings, effective: null });
      if (/smart-rules\/stats/.test(url)) return json({ stats: {} });
      return json({ rules: [rule] });
    }));
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SmartRulesTab workspaceId="ws-1" masterEnabled onToggleMaster={() => {}} locale="en" locales={['en', 'fa']} localeLabels={LOCALES} />
      </QueryClientProvider>,
    );
  };
  const rowButtons = async () => {
    const card = (await screen.findByText('Pricing help')).closest('.card-elevated')!;
    return [...card.querySelectorAll('button')].slice(-3) as HTMLButtonElement[];
  };
  const saidSo = () => waitFor(() => expect(h.toast.mock.calls.map(([x]) => x)).toEqual([
    { variant: 'destructive', description: 'That did not work. Please try again.' },
  ]));

  it('duplicating a rule says so', async () => {
    open();
    fireEvent.click((await rowButtons())[1]);
    await saidSo();
  });

  it('removing a rule says so', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    open();
    fireEvent.click((await rowButtons())[2]);
    await saidSo();
  });

  it('an AI nudge setting says so', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: /conservative/i }));
    await saidSo();
  });

  it('a rule stored with an empty language opens without it', async () => {
    open();
    fireEvent.click((await rowButtons())[0]);
    fireEvent.click(screen.getAllByRole('button', { name: /^5/ })[0]);
    expect((screen.getByRole('button', { name: /publish/i }) as HTMLButtonElement).disabled).toBe(false);
  });
});
