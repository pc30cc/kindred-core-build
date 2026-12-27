/** Widget → Chat tools: the switches, what the plan lacks, the menu drawn with what is on, the rating's look. The two parts that mail a visitor: ./mailParts.test.tsx. */
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { chatControlsEn as W, chatControlsFa, chatControlsTr } from '@/i18n/chatControls';
import en from '@/i18n/locales/en';
import { capabilityLabel } from '@/lib/capability-i18n';
import { readWidgetWords } from '../../../scripts/build/widgetLocales.mjs';
import { CONTROL_SWITCHES, RATING_STYLES, RATING_STYLE_SWITCH } from '../../../shared/widgetControls';
import { CONTROL_WORDS } from '../../../shared/widgetControlsWords';
import { ALL_KEYS, allOn, changes, chosen, eachTest, look, menu, note, part, parts, press, row, show, toggle } from './harness';

const onSale = vi.hoisted(() => ({ keys: [] as readonly string[] }));
vi.mock('@/hooks/useKeysOnSale', () => ({ useKeysOnSale: (keys: readonly string[]) => keys.filter((key) => onSale.keys.includes(key)) }));

eachTest();
const PARTS = ['menu', 'window', 'end', 'export'] as const;
const locked = () => document.querySelector('[data-locked-widget-features]');

describe('the switches', () => {
  it('are off until each is turned on, and each saves its own column alone, both ways', async () => {
    show();
    expect(parts()).toEqual(PARTS);
    for (const id of PARTS) {
      expect(toggle(id).getAttribute('aria-checked'), id).toBe('false');
      await press(toggle(id));
      expect(changes.at(-1), id).toEqual({ [CONTROL_SWITCHES[id].column]: true });
      expect(toggle(id).getAttribute('aria-checked'), id).toBe('true');
    }
    await press(toggle('end'));
    expect(changes.at(-1)).toEqual({ end_chat_enabled: false });
    expect(changes).toHaveLength(PARTS.length + 1);
  });

  it('each has its name and one plain sentence read with it', () => {
    show();
    for (const id of PARTS) {
      expect(toggle(id)).toHaveAccessibleName(W.parts[id]);
      expect(toggle(id)).toHaveAccessibleDescription(W.parts[`${id}Hint`]);
      expect(note(part(id)), id).toBeNull();
    }
    expect(W.parts.windowHint).toContain('not offered on phones');
    expect(W.parts.endHint).toContain('Nothing is deleted');
  });

  it('nothing about mail to visitors is there while the platform sends them none, not even with a plan or a plan on sale that has it', () => {
    onSale.keys = ALL_KEYS;
    const view = show({ settings: allOn() });
    expect(parts()).toEqual(PARTS);
    expect(document.body.textContent).not.toMatch(/e-?mail/i);
    view.unmount();
    show({ plan: [] });
    expect(locked()!.getAttribute('data-locked-widget-features')!.split(' ')).toEqual([...PARTS.map((id) => CONTROL_SWITCHES[id].planKey), RATING_STYLE_SWITCH.planKey]);
    expect(document.body.textContent).not.toMatch(/e-?mail/i);
    onSale.keys = [];
  });
});

describe('what the plan lacks', () => {
  it('is named once with the way to the plans, and what is on of it stays only to be turned off', async () => {
    onSale.keys = ALL_KEYS;
    show({ plan: [CONTROL_SWITCHES.menu.planKey], settings: row({ end_chat_enabled: true, chat_menu_enabled: true }) });
    expect(parts()).toEqual(['menu', 'end']);
    expect(locked()!.textContent).toContain(capabilityLabel(CONTROL_SWITCHES.window.planKey, 'en'));
    expect(locked()!.textContent).not.toContain(capabilityLabel(CONTROL_SWITCHES.menu.planKey, 'en'));
    expect(locked()!.querySelector('a')!.getAttribute('href')).toContain('/billing');
    expect(note(part('end'))).toBe(W.lockedKept);
    expect(toggle('end')).toHaveAccessibleDescription(`${W.parts.endHint} ${W.lockedKept}`);
    // Visitors do not have it: the menu drawn below does not show it either.
    expect(menu()).toEqual(['history', 'sound']);
    await press(toggle('end'));
    expect(changes).toEqual([{ end_chat_enabled: false }]);
    expect(parts()).toEqual(['menu']);
    onSale.keys = [];
  });

  it('with no plan to sell it, one line says so; before migration 453 one line says it is on its way', () => {
    const view = show({ plan: [] });
    expect(document.querySelector('[data-controls-none]')!.textContent).toBe(W.none);
    expect(document.querySelectorAll('[role="switch"], [role="radio"]')).toHaveLength(0);
    view.unmount();
    show({ settings: { chat_enabled: true } });
    expect(document.querySelector('[data-controls-updating]')!.textContent).toBe(W.updating);
    expect(document.querySelectorAll('[role="switch"], [role="radio"]')).toHaveLength(0);
  });

  it('with the live chat off, or not in the plan, it says that visitors have none of it now', () => {
    for (const off of [{ settings: row({ chat_enabled: false, chat_menu_enabled: true }) }, { without: ['chat'], settings: row({ chat_menu_enabled: true }) }]) {
      const view = show(off);
      expect(document.querySelector('[data-controls-chat-off]')!.textContent).toBe(W.chatOff);
      expect(document.querySelector('[data-menu-preview]')).toBeNull();
      expect(parts()).toEqual(PARTS);
      view.unmount();
    }
  });
});

describe('the menu, drawn with what is on', () => {
  it('has the widget’s items in the widget’s order and words, and follows a switch at once', async () => {
    show({ languages: true });
    expect(document.querySelector('[data-menu-empty]')!.textContent).toBe(W.preview.empty);
    await press(toggle('end'));
    expect(menu()).toEqual(['end']);
    await press(toggle('menu'));
    expect(menu()).toEqual(['history', 'sound', 'language', 'end']);
    await press(toggle('export'));
    await press(toggle('window'));
    expect(menu()).toEqual(['history', 'sound', 'language', 'window', 'pdf', 'end']);
    const labels = [...document.querySelectorAll('[data-menu-item]')].map((el) => el.textContent);
    expect(labels).toEqual([W.preview.history, CONTROL_WORDS.en.sound, W.preview.language, CONTROL_WORDS.en.window, CONTROL_WORDS.en.pdf, CONTROL_WORDS.en.end]);
    await press(toggle('menu'));
    expect(menu()).toEqual(['window', 'pdf', 'end']);
  });

  it('has the tickets and the calls that other tabs turn on; the calls alone, with a row of their own in the chat, bring no menu', () => {
    const on = { ticket_mode: 'both', call_actions_enabled: true } as const;
    const calls = ['voice', 'video', 'callback'];
    const drawn = (options: Parameters<typeof show>[0]) => { const one = show({ plan: [...ALL_KEYS, 'widget_tickets', 'widget_call_actions'], ...options }); const ids = menu(); one.unmount(); return ids; };
    expect(drawn({ settings: row(on) })).toEqual(['ticket', 'tickets', ...calls]);
    expect(drawn({ settings: row({ ...on, ticket_mode: 'off' }) })).toEqual([]);
    expect(drawn({ settings: row({ ...on, ticket_mode: 'off', end_chat_enabled: true }) })).toEqual([...calls, 'end']);
    expect(drawn({ template: 't2', settings: row({ ...on, ticket_mode: 'off' }) })).toEqual(['history', 'sound', ...calls]);
  });

  it('t1 and t2 have a menu of their own from the start; for them the switch adds the language', () => {
    for (const template of ['t1', 't2', 't1-intl', 't2-intl']) {
      const one = show({ template, languages: true });
      expect(menu(), template).toEqual(['history', 'sound']);
      expect(toggle('menu')).toHaveAccessibleDescription(W.parts.menuOwn);
      one.unmount();
      const alone = show({ template, settings: row({ chat_menu_enabled: true }) });
      expect(menu(), template).toEqual(['history', 'sound']);
      expect(note(part('menu'))).toBe(W.parts.menuOneLanguage);
      alone.unmount();
      const more = show({ template, languages: true, settings: row({ chat_menu_enabled: true }) });
      expect(menu(), template).toEqual(['history', 'sound', 'language']);
      expect(note(part('menu'))).toBeNull();
      more.unmount();
    }
    for (const template of ['default', 'intl']) {
      const one = show({ template });
      expect(toggle('menu'), template).toHaveAccessibleDescription(W.parts.menuHint);
      one.unmount();
      const more = show({ template, languages: true });
      expect(toggle('menu'), template).toHaveAccessibleDescription(`${W.parts.menuHint} ${W.parts.menuLanguage}`);
      more.unmount();
    }
  });
});

describe('the look of the rating', () => {
  it('is one of four drawn choices, and goes back to the template’s own', async () => {
    show();
    expect([...document.querySelectorAll('[data-rating-style]')].map((el) => el.getAttribute('data-rating-style'))).toEqual(RATING_STYLES);
    expect(chosen()).toBe('auto');
    for (const id of RATING_STYLES) expect(look(id)).toHaveAccessibleName(W.rating.looks[id]);
    await press(look('faces'));
    expect(changes).toEqual([{ rating_style: 'faces' }]);
    expect(chosen()).toBe('faces');
    await press(look('auto'));
    expect(changes.at(-1)).toEqual({ rating_style: 'auto' });
    expect(chosen()).toBe('auto');
  });

  it('draws each look with five steps, and the template’s own as the template has it', () => {
    for (const [template, own] of [['default', 'stars'], ['intl', 'stars'], ['t1', 'stars'], ['t1-intl', 'stars'], ['t2', 'faces'], ['t2-intl', 'faces']]) {
      const view = show({ template });
      const drawn = [...document.querySelectorAll('[data-rating-drawn]')];
      expect(drawn.map((el) => el.getAttribute('data-rating-drawn')), template).toEqual([own, 'stars', 'faces', 'numbers']);
      for (const el of drawn) expect(el.children).toHaveLength(5);
      view.unmount();
    }
  });

  it('without the plan a stored one can only go back; then the card is gone', async () => {
    show({ plan: [], settings: row({ rating_style: 'numbers' }) });
    const card = document.querySelector('[data-controls-rating]')!;
    expect(note(card)).toBe(W.rating.lockedKept);
    expect(chosen()).toBe('numbers');
    expect(RATING_STYLES.map((id) => look(id).disabled)).toEqual([false, true, true, true]);
    await press(look('stars'));
    expect(changes).toEqual([]);
    await press(look('auto'));
    expect(changes).toEqual([{ rating_style: 'auto' }]);
    expect(document.querySelector('[data-controls-rating]')).toBeNull();
  });

  it('says when the template does not ask for a rating at all', () => {
    show({ template: 't1', options: { csat: false } });
    expect(note(document.querySelector('[data-controls-rating]')!)).toBe(W.optionOff.replace('{{option}}', en.widgetCatalog.options.csat));
    expect(screen.getByRole('radiogroup')).toHaveAccessibleDescription(/Widget → Appearance/);
  });

  it('in Persian the numbers are Persian', () => {
    show({ locale: 'fa' });
    expect(look('numbers').querySelector('[data-rating-drawn]')!.textContent).toBe('۱۲۳۴۵');
    expect(document.querySelector('[data-chat-controls]')!.getAttribute('dir')).toBe('rtl');
    expect(screen.getByText(chatControlsFa.rating.title)).not.toBeNull();
  });
});

describe('the words', () => {
  it('are the same in the three languages, with the same values in them', () => {
    const walk = (value: unknown, path = ''): [string, string[]][] => (typeof value === 'string'
      ? [[path, [...new Set(value.match(/\{\{\w+\}\}/g) ?? [])].sort()]]
      : Object.entries(value as object).flatMap(([key, item]) => walk(item, `${path}.${key}`)));
    expect(walk(chatControlsFa)).toEqual(walk(W));
    expect(walk(chatControlsTr)).toEqual(walk(W));
  });

  it('the two items the platform’s words do not hold say what the widget itself says', () => {
    const core = readWidgetWords().core as Record<string, Record<string, string>>;
    for (const [locale, words] of Object.entries({ en: W, fa: chatControlsFa, tr: chatControlsTr })) {
      expect(words.preview.history, locale).toBe(core[locale].wyPastConversations);
      expect(words.preview.language, locale).toBe(core[locale].langTitle);
    }
  });
});
