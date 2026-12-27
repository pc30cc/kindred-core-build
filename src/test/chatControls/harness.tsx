/** Widget → Chat tools as the widget page holds it: a change shows at once and is noted, a refused one goes back. */
import { afterEach, beforeEach, expect } from 'vitest';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { useState } from 'react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import { ChatControlsSection } from '@/features/chatControls/ChatControlsSection';
import type { WidgetSettings } from '@/types/models';
import { CONTROL_COLUMNS, CONTROL_SWITCHES, RATING_STYLE_SWITCH, type ControlPart } from '../../../shared/widgetControls';
import type { ChatTemplateOptions } from '../../../shared/chatTemplateCatalog';

/** The row as migration 453 makes it: everything off, the template's own rating. */
export const row = (patch: Partial<WidgetSettings> = {}): Partial<WidgetSettings> => ({
  chat_enabled: true, ...Object.fromEntries(CONTROL_COLUMNS.map((column) => [column, column === RATING_STYLE_SWITCH.column ? 'auto' : false])), ...patch,
});
export const ALL_KEYS: readonly string[] = [...Object.values(CONTROL_SWITCHES).map((part) => part.planKey), RATING_STYLE_SWITCH.planKey];
export const allOn = (): Partial<WidgetSettings> => row(Object.fromEntries(Object.values(CONTROL_SWITCHES).map(({ column }) => [column, true])));

export interface Shown {
  settings?: Partial<WidgetSettings>;
  /** The plan's keys of these parts. */
  plan?: readonly string[];
  /** Keys of other parts the plan lacks. */
  without?: readonly string[];
  template?: string;
  options?: ChatTemplateOptions;
  languages?: boolean;
  locale?: 'en' | 'fa';
}
export const changes: Partial<WidgetSettings>[] = [];

export function show({ settings = row(), plan = ALL_KEYS, without = [], template = 'default', options = {}, languages = false, locale = 'en' }: Shown = {}) {
  function Held() {
    const [live, setLive] = useState(settings);
    return (
      <ChatControlsSection
        settings={live} gives={(key) => plan.includes(key)} includes={(key) => !without.includes(key)}
        template={{ id: template, options }} languages={languages}
        onChange={(patch) => { changes.push(patch); setLive((now) => ({ ...now, ...patch })); }}
      />
    );
  }
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={locale === 'fa' ? fa : en}><MemoryRouter><Held /></MemoryRouter></I18nProvider>
    </QueryClientProvider>,
  );
}

export function eachTest() {
  beforeEach(() => {
    changes.length = 0;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  });
  afterEach(cleanup);
}

export const parts = () => [...document.querySelectorAll('[data-control-part]')].map((el) => el.getAttribute('data-control-part'));
export const part = (id: ControlPart) => document.querySelector<HTMLElement>(`[data-control-part="${id}"]`)!;
export const toggle = (id: ControlPart) => within(part(id)).getByRole('switch') as HTMLButtonElement;
export const note = (within_: ParentNode) => within_.querySelector('[data-control-note]')?.textContent ?? null;
export const menu = () => [...document.querySelectorAll('[data-menu-item]')].map((el) => el.getAttribute('data-menu-item'));
export const look = (id: string) => document.querySelector<HTMLButtonElement>(`[data-rating-style="${id}"]`)!;
export const press = (el: HTMLElement) => act(async () => { fireEvent.click(el); });
export const chosen = () => {
  const on = [...document.querySelectorAll('[data-rating-style][aria-checked="true"]')];
  expect(on).toHaveLength(1);
  return on[0].getAttribute('data-rating-style');
};
