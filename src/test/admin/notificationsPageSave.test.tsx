/**
 * Super Admin → Notifications: a save sends what was changed and nothing
 * else, so a setting nobody touched keeps following the shipped defaults (or
 * what another admin saved meanwhile) and never decides whether a save goes
 * through.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import type { PushPlatformSettings } from '@/hooks/useAdminNotifications';

const state = vi.hoisted(() => ({ data: null as unknown, saved: [] as unknown[] }));
vi.mock('@/hooks/useAdminNotifications', async (orig) => ({
  ...(await orig<typeof import('@/hooks/useAdminNotifications')>()),
  useNotificationSettings: () => ({ data: state.data, isLoading: false, error: null }),
  useSaveNotificationSettings: () => ({ isPending: false, mutateAsync: async (patch: unknown) => { state.saved.push(patch); } }),
}));
// The tabs are not the subject: each control they hold is one `set(patch)`.
vi.mock('@/components/admin/notifications/NotificationStatusTab', () => ({
  NotificationStatusTab: ({ draft, set }: { draft: PushPlatformSettings; set: (p: Partial<PushPlatformSettings>) => void }) => (
    <>
      <button onClick={() => set({ push_enabled: !draft.push_enabled })}>toggle push</button>
      <button onClick={() => set({ categories: draft.categories.map((c) => ({ ...c, eventTypes: [...c.eventTypes, 'handoff'] })) })}>edit categories</button>
      <button onClick={() => set({ default_quiet_hours_timezone: 'Mars/Olympus' })}>unknown zone</button>
    </>
  ),
}));

import AdminNotificationsPage from '@/pages/admin/NotificationsPage';

const settings = {
  push_enabled: true,
  default_preview: true,
  dispatch_log_retention_days: 30,
  categories: [{ id: 'WEBYAR_MESSAGE', eventTypes: ['new_message', 'assignment'], actions: [] }],
  templates: { new_message: { title: { default: '{{sender}}' }, body: { default: '{{preview}}' } } },
  updated_at: '2026-12-01T00:00:00Z',
};

beforeEach(() => {
  state.saved = [];
  state.data = { settings, transport: { configured: true, projectId: 'p', clientEmailMasked: null }, provisioned: false };
});

const page = () => render(
  <I18nProvider initialLocale="en" initialTranslations={en}><AdminNotificationsPage /></I18nProvider>,
);
const press = (label: string) => fireEvent.click(screen.getByText(label));

describe('Super Admin → Notifications, Save', () => {
  it('sends the one switch that was flipped', async () => {
    page();
    press('toggle push');
    press(en.admin.notifications.common.save);
    await waitFor(() => expect(state.saved).toEqual([{ push_enabled: false }]));
  });

  it('sends a changed list whole, and not what was put back', async () => {
    page();
    press('toggle push');
    press('toggle push');
    press('edit categories');
    press(en.admin.notifications.common.save);
    await waitFor(() => expect(state.saved).toEqual([
      { categories: [{ id: 'WEBYAR_MESSAGE', eventTypes: ['new_message', 'assignment', 'handoff'], actions: [] }] },
    ]));
  });

  it('a time zone that does not exist is named on its field, and not sent', async () => {
    page();
    press('unknown zone');
    press(en.admin.notifications.common.save);
    const unknown = en.admin.notifications.policy.quietTimezoneUnknown;
    expect(await screen.findByText(unknown)).toBeInTheDocument();
    expect(screen.getByDisplayValue('Mars/Olympus')).toBeInTheDocument();
    expect(state.saved).toEqual([]);

    fireEvent.change(screen.getByDisplayValue('Mars/Olympus'), { target: { value: 'Europe/Istanbul' } });
    expect(screen.queryByText(unknown)).toBeNull();
    press(en.admin.notifications.common.save);
    await waitFor(() => expect(state.saved).toEqual([{ default_quiet_hours_timezone: 'Europe/Istanbul' }]));
  });
});
