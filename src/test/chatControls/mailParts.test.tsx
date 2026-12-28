/** Widget → Chat tools once the platform sends mail to visitors (shared/visitorEmail.ts, off as it ships): its two parts are there like the others, last of the switches. */
import { describe, expect, it, vi } from 'vitest';
import { chatControlsEn as W } from '@/i18n/chatControls';
import en from '@/i18n/locales/en';
import { capabilityLabel } from '@/lib/capability-i18n';
import { CONTROLS_PLAN_KEYS } from '@/lib/widgetTabs';
import { CONTROL_WORDS } from '../../../shared/widgetControlsWords';
import { ALL_KEYS, allOn, changes, eachTest, menu, note, part, parts, press, row, show, toggle } from './harness';

vi.mock('../../../shared/visitorEmail', async (original) => ({ ...(await original<object>()), VISITOR_EMAIL_FEATURES_ENABLED: true }));
vi.mock('@/hooks/useKeysOnSale', () => ({ useKeysOnSale: () => [] }));

eachTest();

describe('the transcript and the rating reminder', () => {
  it('are switches with the others, each saved alone', async () => {
    show();
    expect(CONTROLS_PLAN_KEYS).toEqual(ALL_KEYS);
    expect(parts()).toEqual(['menu', 'window', 'end', 'export', 'transcript', 'reminder']);
    await press(toggle('transcript'));
    await press(toggle('reminder'));
    expect(changes).toEqual([{ transcript_email_enabled: true }, { rating_reminder_enabled: true }]);
    expect(toggle('transcript')).toHaveAccessibleDescription(W.parts.transcriptHint);
    // The reminder is a mail of the server: nothing of it is in the visitor's menu.
    expect(menu()).toEqual(['transcript']);
    expect(document.querySelector('[data-menu-item="transcript"]')!.textContent).toBe(CONTROL_WORDS.en.transcript);
  });

  it('stand in the menu where the visitor finds them', () => {
    show({ settings: allOn(), languages: true });
    expect(menu()).toEqual(['history', 'sound', 'language', 'window', 'pdf', 'transcript', 'end']);
  });

  it('say what keeps them from the visitor: the template’s own option, or a plan without the assistant', () => {
    const view = show({ settings: allOn(), template: 't1', options: { transcriptEmail: false }, without: ['ai_assistant'] });
    expect(note(part('transcript'))).toBe(W.optionOff.replace('{{option}}', en.widgetCatalog.options.transcriptEmail));
    expect(menu()).not.toContain('transcript');
    expect(note(part('reminder'))).toBe(W.needs.replace('{{feature}}', capabilityLabel('ai_assistant', 'en')));
    view.unmount();
    show({ settings: allOn(), template: 't1' });
    expect([note(part('transcript')), note(part('reminder'))]).toEqual([null, null]);
  });

  it('without the plan are there only while on, to be turned off', async () => {
    show({ plan: [], settings: row({ transcript_email_enabled: true }) });
    expect(parts()).toEqual(['transcript']);
    expect(note(part('transcript'))).toBe(W.lockedKept);
    expect(menu()).toEqual([]);
    await press(toggle('transcript'));
    expect(changes).toEqual([{ transcript_email_enabled: false }]);
    expect(document.querySelector('[data-controls-none]')!.textContent).toBe(W.none);
  });
});
