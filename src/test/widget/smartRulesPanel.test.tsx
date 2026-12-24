/**
 * The panel's smart actions (Widget page, src/components/app/widget/smart):
 *
 *   - a language of a message exists once something is written in it: looking
 *     at its tab adds nothing, and a language emptied again is gone, so
 *     neither keeps the rule from being published;
 *   - only variables the visitor's page fills are offered;
 *   - duplicating or removing a rule says when it failed;
 *   - saving a rule changes what is written, never whether visitors get it:
 *     only publishing, unpublishing and the switch do, and a live rule with
 *     changes nobody published says so;
 *   - a new rule whose publishing fails is one rule, however often it is tried;
 *   - "greater than" and "less than" are for numbers.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

import { hasUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { SmartRuleEditor } from '@/components/app/widget/smart/SmartRuleEditor';
import { SmartRulesTab } from '@/components/app/widget/smart/SmartRulesTab';
import { SMART_VARIABLES, createEmptySmartRule, operatorForField, validateSmartRuleForPublish, type SmartRuleDraft } from '@/lib/widget/smartRules';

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

it('the days are listed from Monday, and stored by their number (0 = Sunday)', () => {
  let current = ready();
  function Editor() {
    const [value, setValue] = useState(current);
    current = value;
    return <SmartRuleEditor value={value} locales={['en']} localeLabels={LOCALES} onChange={setValue} onCancel={() => {}} onSave={() => {}} />;
  }
  render(<Editor />);
  fireEvent.click(screen.getAllByRole('button', { name: /^4/ })[0]);
  const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const days = screen.getAllByRole('button').filter((b) => names.includes(b.textContent || ''));
  expect(days.map((b) => b.textContent)).toEqual(names);
  fireEvent.click(days[0]);
  fireEvent.click(days[6]);
  expect(current.schedule_config.weekdays).toEqual([1, 0]);
});

it('what is written in a smart action is unsaved until it is as it was', () => {
  function Editor() {
    const [value, setValue] = useState(ready);
    return <SmartRuleEditor value={value} locales={['en']} localeLabels={LOCALES} onChange={setValue} onCancel={() => {}} onSave={() => {}} />;
  }
  const { unmount } = render(<Editor />);
  const name = screen.getByDisplayValue('Pricing help');
  expect(hasUnsavedChanges()).toBe(false);
  fireEvent.change(name, { target: { value: 'Pricing' } });
  expect(hasUnsavedChanges()).toBe(true);
  fireEvent.change(name, { target: { value: 'Pricing help' } });
  expect(hasUnsavedChanges()).toBe(false);
  fireEvent.change(name, { target: { value: 'Pricing' } });
  unmount();
  expect(hasUnsavedChanges()).toBe(false);
});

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

describe('a condition that compares numbers', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  const withCondition = (field: string, operator: string, value: string) => ({
    ...ready(), id: ID, workspace_id: ID, status: 'active',
    audience_config: { match: 'all', conditions: [{ field, operator, value }], groups: [] },
  }) as unknown as SmartRuleDraft;

  it('is published for the pages of a session, not for text', () => {
    expect(validateSmartRuleForPublish(withCondition('session_page_count', 'gt', '3'))).toEqual([]);
    for (const operator of ['gt', 'lt']) {
      expect(validateSmartRuleForPublish(withCondition('page_path', operator, '/pricing')))
        .toEqual([{ path: 'audience_config.conditions.0.operator', message: 'number_field_only' }]);
    }
  });

  it.each([['gt', 'page_path', 'equals'], ['gt', 'session_page_count', 'gt'], ['contains', 'page_path', 'contains']])(
    'with "%s", a change of the field to %s leaves "%s"', (operator, field, left) => {
      expect(operatorForField(field as 'page_path', operator as 'gt')).toBe(left);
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
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  const open = () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method) return json({ error: 'forbidden' }, 403);
      if (/ai-nudge-settings/.test(url)) return json({ error: 'unavailable' }, 503);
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

  it('a rule stored with an empty language opens without it', async () => {
    open();
    fireEvent.click((await rowButtons())[0]);
    fireEvent.click(screen.getAllByRole('button', { name: /^5/ })[0]);
    expect((screen.getByRole('button', { name: /publish/i }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('saving a rule', () => {
  const stored = (status: 'draft' | 'active' | 'paused', over = {}) => ({
    ...ready(), id: '11111111-1111-4111-8111-111111111111', workspace_id: '22222222-2222-4222-8222-222222222222', status, ...over,
  });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const writes: Array<{ method: string; path: string; body: Record<string, unknown> | null }> = [];

  const open = (rules: unknown[], answer: (path: string) => Response = () => json({ rule: rules[0] })) => {
    writes.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^.*\/smart-rules/, '');
      if (init?.method) {
        writes.push({ method: init.method, path, body: init.body ? JSON.parse(String(init.body)) : null });
        return answer(path);
      }
      if (/ai-nudge-settings/.test(url)) return json({ settings: null, effective: null, error: 'x' }, 503);
      return json(/stats$/.test(url) ? { stats: {} } : { rules });
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SmartRulesTab workspaceId="ws-1" masterEnabled onToggleMaster={() => {}} locale="en" locales={['en']} localeLabels={LOCALES} />
      </QueryClientProvider>,
    );
  };
  const edit = async (button: RegExp) => {
    const card = (await screen.findByText('Pricing help')).closest('.card-elevated')!;
    fireEvent.click([...card.querySelectorAll('button')].slice(-3)[0]);
    fireEvent.change(screen.getByDisplayValue('Pricing help'), { target: { value: 'Pricing, new' } });
    fireEvent.click(screen.getAllByRole('button', { name: /^5/ })[0]);
    fireEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(h.toast).toHaveBeenCalled());
  };

  it.each(['active', 'paused'] as const)('%s: a saved draft writes what changed and leaves its delivery alone', async (status) => {
    open([stored(status)]);
    await edit(/save draft/i);
    expect(writes.map((w) => w.method)).toEqual(['PATCH']);
    expect(writes[0].body).toMatchObject({ name: 'Pricing, new' });
    expect(writes[0].body).not.toHaveProperty('status');
  });

  it('two clicks at once save it once', async () => {
    open([stored('active')]);
    fireEvent.click([...(await screen.findByText('Pricing help')).closest('.card-elevated')!.querySelectorAll('button')].slice(-3)[0]);
    fireEvent.change(screen.getByDisplayValue('Pricing help'), { target: { value: 'Pricing, new' } });
    fireEvent.click(screen.getAllByRole('button', { name: /^5/ })[0]);
    const button = screen.getByRole('button', { name: /save draft/i });
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(h.toast).toHaveBeenCalled());
    expect(writes).toHaveLength(1);
  });

  it('a live rule is not taken down on the way to its next version', async () => {
    open([stored('active')], (path) => (/publish$/.test(path) ? json({ error: 'internal_error' }, 500) : json({ rule: stored('active') })));
    await edit(/publish/i);
    expect(writes.map((w) => `${w.method} ${w.path.split('/').slice(2).join('/')}`)).toEqual(['PATCH ', 'POST publish']);
    expect(writes[0].body).not.toHaveProperty('status');
  });

  it('a new rule that was written but not published is the rule the next try saves', async () => {
    const created = stored('draft');
    open([], (path) => (/publish$/.test(path) ? json({ error: 'internal_error' }, 500) : json({ rule: created })));
    fireEvent.click(await screen.findByRole('button', { name: /create/i }));
    const step = (n: RegExp) => fireEvent.click(screen.getAllByRole('button', { name: n })[0]);
    const boxes = (tag: string) => screen.getAllByRole('textbox').filter((el) => el.tagName === tag);
    fireEvent.change(boxes('INPUT')[0], { target: { value: 'Pricing help' } });
    step(/^3/);
    fireEvent.change(boxes('TEXTAREA')[0], { target: { value: 'Need help?' } });
    step(/^5/);
    for (const times of [1, 2]) {
      fireEvent.click(screen.getByRole('button', { name: /publish/i }));
      await waitFor(() => expect(h.toast).toHaveBeenCalledTimes(times));
      await waitFor(() => expect((screen.getByRole('button', { name: /publish/i }) as HTMLButtonElement).disabled).toBe(false));
    }
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([
      'POST ', `POST /${created.id}/publish`, `PATCH /${created.id}`, `POST /${created.id}/publish`,
    ]);
    // What was written stays in the editor.
    step(/^3/);
    expect(boxes('TEXTAREA')[0]).toHaveProperty('value', 'Need help?');
  });

  it('a live rule with changes nobody published says so', async () => {
    open([stored('active', { unpublished_changes: true })]);
    expect(await screen.findByText('Unpublished changes')).toBeTruthy();
  });

  it('one without, and one that is not live, do not', async () => {
    open([stored('active', { unpublished_changes: false }), stored('paused', { id: '33333333-3333-4333-8333-333333333333', unpublished_changes: true })]);
    await waitFor(() => expect(screen.getAllByText('Pricing help')).toHaveLength(2));
    expect(screen.queryByText('Unpublished changes')).toBeNull();
  });
});
