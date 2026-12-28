/** The links from a text's own screen to its translations: when there is one, and where it leads. */
import { cleanup, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TranslateLink } from '@/features/contentTranslation/TranslateLink';
import { contentServer } from './fakeServer';
import { plansRead, show } from './harness';

vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }), useWorkspacePath: () => (path: string) => `/acme${path}` }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const TEXTS = [{ kind: 'widget_text', field: 'welcome', source: 'Welcome!' }, { kind: 'topic', item: 't1', field: 'label', source: 'Delivery' }];
const link = (kind: string) => document.querySelector<HTMLAnchorElement>(`[data-translate-link="${kind}"]`);

describe('TranslateLink', () => {
  it('leads to its text and counts what is outdated, for a kind and for all; a link to one field claims nothing', async () => {
    const server = contentServer(structuredClone(TEXTS));
    server.write({ kind: 'topic', item_id: 't1', field: 'label' }, 'de', { live: 'Versand', liveOf: 'h:Shipping' });
    show(server, <><TranslateLink /><TranslateLink kind="topic" /><TranslateLink kind="widget_text" field="welcome" /></>);
    await waitFor(() => expect(link('all')).not.toBeNull());
    expect(link('all')!.getAttribute('href')).toBe('/acme/translations');
    expect(link('all')!.textContent).toContain('1 outdated');
    expect(link('topic')!.getAttribute('href')).toBe('/acme/translations?kind=topic');
    expect(link('topic')!.textContent).toContain('1 outdated');
    expect(link('widget_text')!.getAttribute('href')).toBe('/acme/translations?kind=widget_text&field=welcome');
    expect(link('widget_text')!.textContent).not.toContain('outdated');
    // Three links, one read.
    expect(server.calls).toHaveLength(1);
  });

  it('is there with a lock without the plan', async () => {
    show(contentServer(structuredClone(TEXTS), { allowed: false }), <TranslateLink />);
    await waitFor(() => expect(link('all')).not.toBeNull());
    expect(link('all')!.getAttribute('aria-label')).toBe('Translations: not in your plan');
    expect(link('all')!.querySelector('.lucide-lock')).not.toBeNull();
  });

  it('with no plan on sale that has them: only where translations are stored, and without a lock', async () => {
    const server = contentServer(structuredClone(TEXTS), { allowed: false, onSale: false });
    server.write({ kind: 'topic', item_id: 't1', field: 'label' }, 'de', { live: 'Versand', liveOf: 'h:Delivery' });
    show(server, <><TranslateLink /><TranslateLink kind="topic" /><TranslateLink kind="widget_text" /></>);
    await plansRead(server);
    expect(link('widget_text')).toBeNull();
    for (const kind of ['all', 'topic']) {
      expect(link(kind)!.getAttribute('aria-label')).toBeNull();
      expect(link(kind)!.querySelector('.lucide-lock')).toBeNull();
    }
  });

  it.each([
    ['one language', contentServer(TEXTS, { languages: ['en'] }), undefined],
    ['a server before the migration', contentServer(TEXTS, { ready: false }), undefined],
    ['texts this person may not edit', contentServer(TEXTS), 'kb_article' as const],
    ['no plan has translations, and none is stored', contentServer(TEXTS, { allowed: false, onSale: false }), undefined],
  ])('is not there: %s', async (_why, server, kind) => {
    show(server, <TranslateLink kind={kind} />);
    await waitFor(() => expect(server.fetch).toHaveBeenCalled());
    await new Promise((done) => { setTimeout(done, 20); });
    expect(document.querySelector('[data-translate-link]')).toBeNull();
  });
});
