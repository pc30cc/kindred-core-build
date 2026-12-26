/**
 * The chat widget template catalog (shared/chatTemplateCatalog.ts): the
 * Super Admin's catalog per edition, what a workspace wears, the merged
 * template options (with the after-chat ones of issue #340), and the
 * validation of a Super Admin save.
 *
 * The rule that matters most: with no catalog (no row, a database from
 * before migration 275) every workspace wears the edition's default, so a
 * deploy changes nothing for any visitor.
 */
import { describe, expect, it } from 'vitest';
import {
  CHAT_TEMPLATE_OPTIONS,
  CHAT_TEMPLATE_TOPIC_CONTACT,
  visitorTopics,
  CHAT_TEMPLATE_OPTION_KEYS,
  CHAT_TEMPLATE_PRECHAT_MODES,
  canonicalChatTemplateId,
  chatTemplateOptionDefaults,
  chatTemplateOptionKeys,
  chatTemplatePickerShown,
  cleanChatTemplateCatalogInput,
  cleanTemplateOptionsInput,
  cleanTemplateText,
  enabledChatTemplateIds,
  readTemplateOptions,
  resolveChatTemplateCatalog,
  resolveChatTemplateOptions,
  resolveWorkspaceChatTemplate,
} from '../../../shared/chatTemplateCatalog';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../../shared/visitorEmail';
import { resolveEditionWidgetTemplateId } from '../../../server/services/widget/presentationAssets';
import { CHAT_WIDGET_TEMPLATES, EDITION_CHAT_WIDGET_TEMPLATES } from '../../../shared/widgetTemplates';

const iranOn = (extra: Record<string, unknown> = {}) => resolveChatTemplateCatalog('iran', {
  default: 'default',
  items: {
    t1: { enabled: true, order: 1, name: { fa: 'فیروزه' }, options: { navMode: 'both', navStyle: 'zz' } },
    t2: { enabled: true, order: 2 },
    ...extra,
  },
});

describe('resolveChatTemplateCatalog — no catalog is today', () => {
  it.each([null, undefined, {}, [], 'x', { items: [] }])('stored %j: only the edition default, worn by everyone', (stored) => {
    const c = resolveChatTemplateCatalog('iran', stored);
    expect(enabledChatTemplateIds(c)).toEqual(['default']);
    expect(c.defaultId).toBe('default');
    expect(chatTemplatePickerShown(c)).toBe(false);
    for (const requested of ['t1', 't2', 'default', 'web-yar', 'intl', null, '', 'nope']) {
      expect(resolveWorkspaceChatTemplate(c, requested)).toBe('default');
    }
  });

  it('every offered id has an entry, in offered order', () => {
    const c = resolveChatTemplateCatalog('iran', null);
    expect(c.entries.map((e) => e.id)).toEqual(EDITION_CHAT_WIDGET_TEMPLATES.iran.offered);
    expect(c.entries.map((e) => e.enabled)).toEqual([true, false, false]);
  });

  it('an unknown edition is Iran; the International edition wears intl and ignores Iranian ids', () => {
    expect(resolveWorkspaceChatTemplate(resolveChatTemplateCatalog(null, null), 'intl')).toBe('default');
    const intl = resolveChatTemplateCatalog('international', { default: 't1', items: { t1: { enabled: true }, intl: { enabled: false } } });
    expect(enabledChatTemplateIds(intl)).toEqual(['intl']);
    expect(intl.defaultId).toBe('intl');
    expect(resolveWorkspaceChatTemplate(intl, 't1')).toBe('intl');
  });

  it('the server resolver without a catalog keeps the edition default whatever is requested', () => {
    expect(resolveEditionWidgetTemplateId('iran', 't1')).toBe('default');
    expect(resolveEditionWidgetTemplateId('iran', 't2')).toBe('default');
    expect(resolveEditionWidgetTemplateId(null, 't1')).toBe('default');
    expect(resolveEditionWidgetTemplateId('international', 't1')).toBe('intl');
    expect(resolveEditionWidgetTemplateId('iran', 't1', iranOn())).toBe('t1');
  });
});

describe('resolveChatTemplateCatalog — the Super Admin catalog', () => {
  it('enabled templates in order; names cleaned; option values validated', () => {
    const c = iranOn();
    expect(enabledChatTemplateIds(c)).toEqual(['default', 't1', 't2']);
    expect(chatTemplatePickerShown(c)).toBe(true);
    const t1 = c.entries.find((e) => e.id === 't1')!;
    expect(t1.name).toEqual({ fa: 'فیروزه' });
    // An unknown value reads as the code default; topics default to none.
    expect(t1.options).toEqual({ navStyle: 'vb', navMode: 'both', topics: [], prechatMode: 'card', csat: true, transcriptEmail: true });
    expect(c.entries.find((e) => e.id === 't2')!.options).toEqual({ topics: [], askExamples: [], csat: true, transcriptEmail: true });
    expect(c.entries.find((e) => e.id === 'default')!.options).toEqual({ csat: true });
  });

  it('order sorts, ties keep the offered order', () => {
    const c = resolveChatTemplateCatalog('iran', { items: { t2: { enabled: true, order: 0 }, default: { order: 5 }, t1: { enabled: true, order: 5 } } });
    expect(c.entries.map((e) => e.id)).toEqual(['t2', 'default', 't1']);
  });

  it('a disabled default is replaced; all disabled force-enables the edition default', () => {
    const moved = resolveChatTemplateCatalog('iran', { default: 't1', items: { default: { enabled: false }, t1: { enabled: true } } });
    expect(moved.defaultId).toBe('t1');
    expect(resolveWorkspaceChatTemplate(moved, null)).toBe('t1');
    expect(resolveWorkspaceChatTemplate(moved, 'default')).toBe('t1');
    const off = resolveChatTemplateCatalog('iran', { default: 't2', items: { default: { enabled: false }, t1: { enabled: false }, t2: { enabled: false } } });
    expect(enabledChatTemplateIds(off)).toEqual(['default']);
    expect(off.defaultId).toBe('default');
    const wrongDefault = resolveChatTemplateCatalog('iran', { default: 't2', items: { t1: { enabled: true } } });
    expect(wrongDefault.defaultId).toBe('default');
  });

  it('a stored default that is not enabled gives way to the edition default, forced on (never another template)', () => {
    // `default` switched off and the stored default disabled (a hand-edited
    // row, or a template no longer offered): the edition default comes back.
    for (const stored of [
      { default: 't2', items: { default: { enabled: false }, t1: { enabled: true }, t2: { enabled: false } } },
      { default: 'gone', items: { default: { enabled: false }, t1: { enabled: true } } },
      { items: { default: { enabled: false }, t1: { enabled: true } } },
    ]) {
      const c = resolveChatTemplateCatalog('iran', stored);
      expect(c.defaultId).toBe('default');
      expect(enabledChatTemplateIds(c)).toEqual(['default', 't1']);
      expect(resolveWorkspaceChatTemplate(c, null)).toBe('default');
      expect(resolveWorkspaceChatTemplate(c, 't1')).toBe('t1');
    }
    // An enabled stored default is kept even with the edition default off.
    const kept = resolveChatTemplateCatalog('iran', { default: 't1', items: { default: { enabled: false }, t1: { enabled: true } } });
    expect(kept.defaultId).toBe('t1');
    expect(enabledChatTemplateIds(kept)).toEqual(['t1']);
  });

  it('a long stored name is cut to 40 characters, bidi controls stripped', () => {
    const c = resolveChatTemplateCatalog('iran', { items: { default: { name: { en: `‮${'x'.repeat(60)}`, tr: '   ' } } } });
    expect(c.entries[0].name).toEqual({ en: 'x'.repeat(40) });
  });
});

describe('resolveWorkspaceChatTemplate', () => {
  it('honours an enabled choice (normalised, legacy-mapped), else the default', () => {
    const c = iranOn();
    expect(resolveWorkspaceChatTemplate(c, ' T1 ')).toBe('t1');
    expect(resolveWorkspaceChatTemplate(c, 'web-yar')).toBe('default');
    expect(resolveWorkspaceChatTemplate(c, null)).toBe('default');
    expect(resolveWorkspaceChatTemplate(c, 'intl')).toBe('default');
  });

  it('a plan without widget_appearance wears the default', () => {
    expect(resolveWorkspaceChatTemplate(iranOn(), 't1', false)).toBe('default');
  });

  it('a disabled choice falls back, and comes back once re-enabled', () => {
    expect(resolveWorkspaceChatTemplate(iranOn({ t1: { enabled: false } }), 't1')).toBe('default');
    expect(resolveWorkspaceChatTemplate(iranOn(), 't1')).toBe('t1');
  });

  it('canonicalChatTemplateId knows only the edition offer', () => {
    expect(canonicalChatTemplateId('iran', 'T2')).toBe('t2');
    expect(canonicalChatTemplateId('iran', 'web-yar')).toBe('default');
    expect(canonicalChatTemplateId('iran', 'intl')).toBeNull();
    expect(canonicalChatTemplateId('international', 't1')).toBeNull();
    expect(canonicalChatTemplateId('iran', 'x'.repeat(40))).toBeNull();
  });
});

describe('template options', () => {
  it('every template has an option list and every offered template a descriptor', () => {
    for (const id of Object.keys(CHAT_WIDGET_TEMPLATES)) expect(CHAT_TEMPLATE_OPTIONS).toHaveProperty(id);
  });

  it('merge: code defaults → Super Admin → workspace, only the keys the template reads', () => {
    const c = iranOn({
      t1: { enabled: true, options: { navStyle: 'vc', topics: [{ label: 'ارسال', icon: 'truck' }] } },
    });
    // The transcript by email reads off while visitor email is switched off
    // (shared/visitorEmail.ts, owner 2026-10-21).
    const t1Rest = { prechatMode: 'card', csat: true, transcriptEmail: false };
    expect(resolveChatTemplateOptions(c, 't1', {})).toEqual({ navStyle: 'vc', navMode: 'active', topics: [{ label: 'ارسال', icon: 'truck' }], ...t1Rest });
    expect(resolveChatTemplateOptions(c, 't1', { navMode: 'none', askExamples: ['x'], logoDirection: 'open', extra: 1 }))
      .toEqual({ navStyle: 'vc', navMode: 'none', topics: [{ label: 'ارسال', icon: 'truck' }], ...t1Rest });
    // An explicit empty list is the workspace's own choice: no topics.
    expect(resolveChatTemplateOptions(c, 't1', { topics: [] }).topics).toEqual([]);
    // An invalid workspace value falls through to the Super Admin's.
    expect(resolveChatTemplateOptions(c, 't1', { navStyle: 'zz' }).navStyle).toBe('vc');
    expect(resolveChatTemplateOptions(c, 't2', { askExamples: ['سفارشم کی می‌رسد؟'], navMode: 'none', prechatMode: 'steps' }))
      .toEqual({ topics: [], askExamples: ['سفارشم کی می‌رسد؟'], csat: true, transcriptEmail: false });
    expect(resolveChatTemplateOptions(c, 'default', { navMode: 'none' })).toEqual({ csat: true });
    expect(resolveChatTemplateOptions(c, 'default', { csat: false })).toEqual({ csat: false });
  });

  it('strict input: unknown keys dropped, bad values refused with their key', () => {
    expect(cleanTemplateOptionsInput({ navStyle: 'va', other: 'x' })).toEqual({ ok: true, value: { navStyle: 'va' } });
    expect(cleanTemplateOptionsInput({ navMode: 'sideways' })).toMatchObject({ ok: false, key: 'navMode' });
    expect(cleanTemplateOptionsInput({ topics: Array.from({ length: 5 }, () => ({ label: 'a', icon: 'box' })) })).toMatchObject({ ok: false, key: 'topics' });
    expect(cleanTemplateOptionsInput({ topics: [{ label: 'a', icon: 'rocket' }] })).toMatchObject({ ok: false, key: 'topics' });
    expect(cleanTemplateOptionsInput({ topics: [{ label: 'x'.repeat(25), icon: 'box' }] })).toMatchObject({ ok: false, key: 'topics' });
    expect(cleanTemplateOptionsInput({ askExamples: ['a', 'b', 'c'] })).toMatchObject({ ok: false, key: 'askExamples' });
    expect(cleanTemplateOptionsInput({ askExamples: ['y'.repeat(61)] })).toMatchObject({ ok: false, key: 'askExamples' });
    expect(cleanTemplateOptionsInput([])).toMatchObject({ ok: false, key: null });
    expect(cleanTemplateOptionsInput(null)).toEqual({ ok: true, value: {} });
  });

  it('empty rows (still being typed) are dropped; text is cleaned', () => {
    expect(cleanTemplateOptionsInput({
      topics: [{ label: '  ', icon: 'box' }, { label: ' مرجوعی‮  کالا ', icon: 'return' }],
      askExamples: ['', '  سفارشم   کی می‌رسد؟ '],
    })).toEqual({
      ok: true,
      value: { topics: [{ label: 'مرجوعی کالا', icon: 'return' }], askExamples: ['سفارشم کی می‌رسد؟'] },
    });
  });

  it('text far beyond its limit is refused before it is cleaned (a 50mb PATCH cannot hold the event loop)', () => {
    // 4x the limit in UTF-16 units passes to the cleaning; one more does not,
    // even when the cleaning would have collapsed it to a short label.
    const padded = (n: number) => 'a' + ' '.repeat(n - 2) + 'b';
    expect(cleanTemplateOptionsInput({ topics: [{ label: padded(96), icon: 'box' }] }))
      .toEqual({ ok: true, value: { topics: [{ label: 'a b', icon: 'box' }] } });
    expect(cleanTemplateOptionsInput({ topics: [{ label: padded(97), icon: 'box' }] })).toMatchObject({ ok: false, key: 'topics' });
    expect(cleanTemplateOptionsInput({ askExamples: [padded(240)] })).toEqual({ ok: true, value: { askExamples: ['a b'] } });
    expect(cleanTemplateOptionsInput({ askExamples: [padded(241)] })).toMatchObject({ ok: false, key: 'askExamples' });
    expect(readTemplateOptions({ topics: [{ label: padded(97), icon: 'box' }], askExamples: [padded(241)] })).toEqual({});
    const huge = 'x'.repeat(20_000_000);
    const started = performance.now();
    expect(cleanTemplateOptionsInput({ topics: [{ label: huge, icon: 'box' }] })).toMatchObject({ ok: false, key: 'topics' });
    expect(cleanTemplateOptionsInput({ askExamples: [huge] })).toMatchObject({ ok: false, key: 'askExamples' });
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('lenient read keeps only valid keys', () => {
    expect(readTemplateOptions({ navStyle: 'vd', navMode: 'nope', topics: 'x', askExamples: ['ok'] }))
      .toEqual({ navStyle: 'vd', askExamples: ['ok'] });
    expect(readTemplateOptions('nope')).toEqual({});
  });

  it('cleanTemplateText keeps the zero-width non-joiner and drops controls', () => {
    expect(cleanTemplateText('قالب‌ها\u0000⁦x⁩')).toBe('قالب‌ها x');
    expect(cleanTemplateText(12)).toBe('');
  });
});

describe('cleanChatTemplateCatalogInput — a Super Admin save', () => {
  const base = { defaultId: 'default', templates: [{ id: 'default', enabled: true }, { id: 't1', enabled: true }] };

  it('builds the row; ids left out keep their stored item; other editions\' ids are dropped', () => {
    const previous = { default: 'default', items: { t2: { enabled: true, order: 7, name: { fa: 'نسیم' } }, intl: { enabled: true } } };
    const r = cleanChatTemplateCatalogInput('iran', {
      defaultId: 't1',
      templates: [
        { id: 'default', enabled: true, order: 0, name: { fa: '  آشنا ', en: null, tr: '' } },
        { id: 't1', enabled: true, order: 1, options: { navStyle: 'va', unknown: true } },
      ],
    }, previous);
    expect(r).toEqual({
      ok: true,
      value: {
        default: 't1',
        items: {
          default: { enabled: true, order: 0, name: { fa: 'آشنا' } },
          t1: { enabled: true, order: 1, options: { navStyle: 'va' } },
          t2: { enabled: true, order: 7, name: { fa: 'نسیم' } },
        },
      },
    });
  });

  it.each([
    [{ ...base, templates: [{ id: 'intl', enabled: true }] }, 'template_not_offered'],
    [{ ...base, templates: [{ id: 'web-yar', enabled: true }] }, 'template_not_offered'],
    [{ ...base, templates: [{ id: 't1', enabled: true }, { id: 'T1', enabled: false }] }, 'duplicate_template'],
    [{ ...base, templates: [{ id: 't1', enabled: true }, { id: 't1', enabled: false }] }, 'duplicate_template'],
    [{ defaultId: 'default', templates: [{ id: 'default', enabled: false }] }, 'no_template_enabled'],
    [{ defaultId: 't2', templates: base.templates }, 'default_not_enabled'],
    [{ defaultId: 'nope', templates: base.templates }, 'default_not_enabled'],
    [{ ...base, templates: [{ id: 't1', enabled: true, name: { fa: 'ن'.repeat(41) } }] }, 'name_too_long'],
    [{ ...base, templates: [{ id: 't1', enabled: true, options: { navMode: 'x' } }] }, 'invalid_template_options'],
    [{ ...base, templates: [{ id: 't1', enabled: true, order: 100 }] }, 'invalid_order'],
  ])('refuses %j with %s', (input, problem) => {
    const r = cleanChatTemplateCatalogInput('iran', input, null);
    expect(r).toMatchObject({ ok: false, problem });
  });

  it('a template never saved counts as disabled when deciding the default (only `default` is on)', () => {
    expect(cleanChatTemplateCatalogInput('iran', { defaultId: 't2', templates: [{ id: 't1', enabled: true }] }, null))
      .toMatchObject({ ok: false, problem: 'default_not_enabled' });
    expect(cleanChatTemplateCatalogInput('iran', { defaultId: 'default', templates: [{ id: 't1', enabled: true }] }, null))
      .toMatchObject({ ok: true });
  });

  it('the International edition accepts only its own ids (intl and its skins), never the Iranian ones', () => {
    expect(cleanChatTemplateCatalogInput('international', { defaultId: 'intl', templates: [{ id: 'intl', enabled: true }] }, null))
      .toEqual({ ok: true, value: { default: 'intl', items: { intl: { enabled: true } } } });
    expect(cleanChatTemplateCatalogInput('international', { defaultId: 'intl', templates: [{ id: 't1-intl', enabled: true }] }, null))
      .toEqual({ ok: true, value: { default: 'intl', items: { 't1-intl': { enabled: true } } } });
    expect(cleanChatTemplateCatalogInput('iran', { defaultId: 'default', templates: [{ id: 't2-intl', enabled: true }] }, null))
      .toMatchObject({ ok: false, problem: 'template_not_offered' });
    expect(cleanChatTemplateCatalogInput('international', { defaultId: 'intl', templates: [{ id: 't1', enabled: true }] }, null))
      .toMatchObject({ ok: false, problem: 'template_not_offered' });
  });

  it('visitor email switched off: the transcript option reads off whatever the Super Admin and the workspace stored', () => {
    expect(VISITOR_EMAIL_FEATURES_ENABLED).toBe(false);
    const c = iranOn({ t1: { enabled: true, options: { transcriptEmail: true } }, t2: { enabled: true, options: { transcriptEmail: true } } });
    expect(resolveChatTemplateOptions(c, 't1', { transcriptEmail: true }).transcriptEmail).toBe(false);
    expect(resolveChatTemplateOptions(c, 't2', { transcriptEmail: true }).transcriptEmail).toBe(false);
    // A template without the option gains no key.
    expect(resolveChatTemplateOptions(c, 'default', { transcriptEmail: true })).toEqual({ csat: true });
  });

  it('what is saved reads back as the same catalog', () => {
    const r = cleanChatTemplateCatalogInput('iran', {
      defaultId: 't2',
      templates: [
        { id: 'default', enabled: false, order: 2 },
        { id: 't1', enabled: true, order: 1, options: { navMode: 'icon' } },
        { id: 't2', enabled: true, order: 0, options: { askExamples: ['کی می‌رسد؟'] } },
      ],
    }, null);
    if (!r.ok) throw new Error('save refused');
    const c = resolveChatTemplateCatalog('iran', r.value);
    expect(c.defaultId).toBe('t2');
    expect(enabledChatTemplateIds(c)).toEqual(['t2', 't1']);
    expect(resolveChatTemplateOptions(c, 't2', {})).toEqual({ topics: [], askExamples: ['کی می‌رسد؟'], csat: true, transcriptEmail: false });
    expect(resolveWorkspaceChatTemplate(c, 'default')).toBe('t2');
  });
});

describe('the after-chat options (issue #340): csat, transcriptEmail, prechatMode', () => {
  it('who reads which: the rating card every template\'s, the transcript both new templates\', the step form Template 1\'s', () => {
    expect(CHAT_TEMPLATE_OPTIONS.t1).toEqual(['navStyle', 'navMode', 'topics', 'homeTopics', 'prechatMode', 'csat', 'transcriptEmail']);
    expect(CHAT_TEMPLATE_OPTIONS.t2).toEqual(['topics', 'askExamples', 'csat', 'transcriptEmail', 'queuePlace']);
    expect(CHAT_TEMPLATE_OPTIONS.default).toEqual(['topics', 'csat', 'queuePlace']);
    expect(CHAT_TEMPLATE_OPTIONS.intl).toEqual(['topics', 'csat', 'queuePlace']);
    expect(CHAT_TEMPLATE_OPTION_KEYS).toEqual(expect.arrayContaining(['prechatMode', 'csat', 'transcriptEmail']));
    expect(CHAT_TEMPLATE_PRECHAT_MODES).toEqual(['card', 'steps']);
  });

  it('defaults: both switches on, the card form', () => {
    expect(chatTemplateOptionDefaults('t2')).toMatchObject({ csat: true, transcriptEmail: true });
    expect(chatTemplateOptionDefaults('t1')).toMatchObject({ prechatMode: 'card', csat: true, transcriptEmail: true });
    expect(chatTemplateOptionDefaults('default')).toEqual({ csat: true });
    expect(chatTemplateOptionDefaults('intl')).toEqual({ csat: true });
  });

  it('only booleans and the two modes are valid; anything else is refused by name or read as the level above', () => {
    expect(cleanTemplateOptionsInput({ csat: false, transcriptEmail: true, prechatMode: 'steps' }))
      .toEqual({ ok: true, value: { csat: false, transcriptEmail: true, prechatMode: 'steps' } });
    for (const bad of ['false', 0, 1, null, 'yes']) {
      expect(cleanTemplateOptionsInput({ csat: bad }), String(bad)).toMatchObject({ ok: false, key: 'csat' });
      expect(cleanTemplateOptionsInput({ transcriptEmail: bad }), String(bad)).toMatchObject({ ok: false, key: 'transcriptEmail' });
    }
    for (const bad of ['Steps', 'wizard', '', true]) {
      expect(cleanTemplateOptionsInput({ prechatMode: bad }), String(bad)).toMatchObject({ ok: false, key: 'prechatMode' });
    }
    expect(readTemplateOptions({ csat: 'false', transcriptEmail: false, prechatMode: 'wizard' })).toEqual({ transcriptEmail: false });
  });

  it('merge: a Super Admin default off, a workspace turning it back on; a key the template does not read is dropped', () => {
    const c = iranOn({ t2: { enabled: true, order: 2, options: { csat: false, transcriptEmail: false } } });
    expect(resolveChatTemplateOptions(c, 't2', {})).toMatchObject({ csat: false, transcriptEmail: false });
    expect(resolveChatTemplateOptions(c, 't2', { csat: true })).toMatchObject({ csat: true, transcriptEmail: false });
    expect(resolveChatTemplateOptions(c, 't2', { csat: 'on' })).toMatchObject({ csat: false });
    expect(resolveChatTemplateOptions(c, 't1', { askExamples: ['x'], prechatMode: 'steps' })).not.toHaveProperty('askExamples');
    expect(resolveChatTemplateOptions(c, 't1', { prechatMode: 'steps' }).prechatMode).toBe('steps');
    expect(resolveChatTemplateOptions(c, 't1', { csat: false }).csat).toBe(false);
    // A Super Admin save keeps them per template.
    const saved = cleanChatTemplateCatalogInput('iran', {
      defaultId: 'default',
      templates: [
        { id: 't1', enabled: true, options: { prechatMode: 'steps', transcriptEmail: false, csat: false } },
        { id: 't2', enabled: true, options: { csat: false } },
      ],
    }, null);
    if (!saved.ok) throw new Error('save refused');
    expect(saved.value.items?.t1?.options).toEqual({ prechatMode: 'steps', transcriptEmail: false, csat: false });
    expect(saved.value.items?.t2?.options).toEqual({ csat: false });
    expect(cleanChatTemplateCatalogInput('iran', { defaultId: 'default', templates: [{ id: 't2', enabled: true, options: { csat: 'no' } }] }, null))
      .toMatchObject({ ok: false, problem: 'invalid_template_options', id: 't2' });
  });

  it('every template draws the closed line (descriptor closedNotice, one conversation per visitor), and rates under it', () => {
    const ids = Object.keys(CHAT_WIDGET_TEMPLATES) as Array<keyof typeof CHAT_WIDGET_TEMPLATES>;
    expect(ids.filter((id) => CHAT_WIDGET_TEMPLATES[id].closedNotice)).toEqual(ids);
    expect(ids.filter((id) => chatTemplateOptionKeys(id).includes('csat'))).toEqual(ids);
    for (const id of ids) expect(chatTemplateOptionDefaults(id), id).toMatchObject({ csat: true });
    // That it is the renderer's own closedNotice: runtimeExt.test.ts.
  });
});

describe('topics in every template, the queue place, and topics that need something (P1)', () => {
  it('a template that got them later has no key until something is set, and none again once it is cleared', () => {
    const c = iranOn();
    for (const stored of [{}, { topics: [], queuePlace: false }, { topics: 'x', queuePlace: 'yes' }]) {
      expect(resolveChatTemplateOptions(c, 'default', stored)).toEqual({ csat: true });
      expect(resolveChatTemplateOptions(c, 't2', stored)).toEqual({ topics: [], askExamples: [], csat: true, transcriptEmail: false });
    }
    expect(resolveChatTemplateOptions(c, 'default', { topics: [{ label: 'a', icon: 'tag' }], queuePlace: true }))
      .toEqual({ topics: [{ label: 'a', icon: 'tag' }], csat: true, queuePlace: true });
    // Template 1 always shows the place: it has no switch.
    expect(resolveChatTemplateOptions(c, 't1', { queuePlace: true })).not.toHaveProperty('queuePlace');
    // The workspace clears what the Super Admin set for everybody.
    const set = iranOn({ default: { enabled: true, options: { topics: [{ label: 'a', icon: 'tag' }], queuePlace: true } } });
    expect(resolveChatTemplateOptions(set, 'default', {})).toMatchObject({ queuePlace: true, topics: [{ label: 'a', icon: 'tag' }] });
    expect(resolveChatTemplateOptions(set, 'default', { topics: [], queuePlace: false })).toEqual({ csat: true });
  });

  it('Template 1 shows its topics on the home only once the workspace says so (P2C)', () => {
    const c = iranOn();
    const topics = [{ label: 'a', icon: 'tag' }];
    for (const homeTopics of [undefined, false, 'yes']) {
      expect(resolveChatTemplateOptions(c, 't1', { topics, homeTopics })).not.toHaveProperty('homeTopics');
    }
    expect(resolveChatTemplateOptions(c, 't1', { topics, homeTopics: true })).toMatchObject({ topics, homeTopics: true });
    expect(chatTemplateOptionDefaults('t1')).not.toHaveProperty('homeTopics');
    // The templates that have always had them there take no switch.
    for (const id of ['default', 't2']) expect(resolveChatTemplateOptions(c, id, { topics, homeTopics: true })).not.toHaveProperty('homeTopics');
    expect(cleanTemplateOptionsInput({ homeTopics: 1 })).toMatchObject({ ok: false, key: 'homeTopics' });
  });

  it('kind, page and fallback: cleaned, kept, and a page that is not https refused by name', () => {
    const topic = (over: Record<string, unknown>) => cleanTemplateOptionsInput({ topics: [{ label: 'Book a demo', icon: 'clock', ...over }] });
    expect(topic({ kind: 'link', url: ' https://example.com/demo ', fallback: ' Ask  us ' })).toEqual({
      ok: true, value: { topics: [{ label: 'Book a demo', icon: 'clock', kind: 'link', url: 'https://example.com/demo', fallback: 'Ask us' }] },
    });
    expect(topic({ kind: 'link', url: '' })).toEqual({ ok: true, value: { topics: [{ label: 'Book a demo', icon: 'clock', kind: 'link' }] } });
    // A page without the kind that opens it is not kept.
    expect(topic({ url: 'https://example.com' })).toEqual({ ok: true, value: { topics: [{ label: 'Book a demo', icon: 'clock' }] } });
    for (const bad of [
      { kind: 'link', url: 'http://example.com' }, { kind: 'link', url: 'javascript:alert(1)' }, { kind: 'link', url: 'https://a:b@example.com' },
      { kind: 'link', url: 'https://example.com/' + 'x'.repeat(300) }, { kind: 'form' }, { kind: 'ai', fallback: 'x'.repeat(25) },
    ]) expect(topic(bad), JSON.stringify(bad)).toMatchObject({ ok: false, key: 'topics' });
  });

  it('visitors never get a chip that promises an AI or a page that is not there', () => {
    const topics = [
      { label: 'Plans', icon: 'card' as const },
      { label: 'Try the assistant', icon: 'chat' as const, kind: 'ai' as const, fallback: 'Talk to support' },
      { label: 'Book a demo', icon: 'clock' as const, kind: 'link' as const, url: 'https://example.com/demo' },
    ];
    expect(visitorTopics(topics, { aiAnswers: true, locale: 'en' })).toEqual([
      { label: 'Plans', icon: 'card' }, { label: 'Try the assistant', icon: 'chat' }, { label: 'Book a demo', icon: 'clock', url: 'https://example.com/demo' },
    ]);
    const without = [topics[0], topics[1], { ...topics[2], url: undefined }];
    expect(visitorTopics(without, { aiAnswers: false, locale: 'fa-IR' })).toEqual([
      { label: 'Plans', icon: 'card' }, { label: 'Talk to support', icon: 'chat' }, { label: CHAT_TEMPLATE_TOPIC_CONTACT.fa, icon: 'clock' },
    ]);
    // Two of them without what they need and without words of their own: one way to the team.
    expect(visitorTopics([{ ...topics[1], fallback: undefined }, { ...topics[2], url: undefined }], { aiAnswers: false, locale: 'xx' }))
      .toEqual([{ label: CHAT_TEMPLATE_TOPIC_CONTACT.en, icon: 'chat' }]);
    for (const words of Object.values(CHAT_TEMPLATE_TOPIC_CONTACT)) expect([...words].length).toBeLessThanOrEqual(24);
  });
});

describe('the International edition\'s skins over Templates 1 and 2 (t1-intl, t2-intl) and their logo direction', () => {
  it('are offered next to intl, which stays the default and the only one on until the Super Admin enables them', () => {
    expect(EDITION_CHAT_WIDGET_TEMPLATES.international).toEqual({ default: 'intl', offered: ['intl', 't1-intl', 't2-intl'] });
    for (const stored of [null, {}, { items: { intl: { enabled: true } } }]) {
      const c = resolveChatTemplateCatalog('international', stored);
      expect(enabledChatTemplateIds(c)).toEqual(['intl']);
      expect(c.entries.map((e) => e.id)).toEqual(['intl', 't1-intl', 't2-intl']);
      for (const requested of ['t1-intl', 't2-intl', 't1', 'intl', null]) expect(resolveWorkspaceChatTemplate(c, requested)).toBe('intl');
    }
    const on = resolveChatTemplateCatalog('international', { items: { 't1-intl': { enabled: true } } });
    expect(enabledChatTemplateIds(on)).toEqual(['intl', 't1-intl']);
    expect(resolveWorkspaceChatTemplate(on, 'T1-INTL ')).toBe('t1-intl');
    expect(resolveWorkspaceChatTemplate(on, 't1')).toBe('intl');
    expect(resolveWorkspaceChatTemplate(on, 't2-intl')).toBe('intl');
    // The Iranian edition never wears them, whatever its row says.
    const iran = iranOn({ 't1-intl': { enabled: true } });
    expect(enabledChatTemplateIds(iran)).not.toContain('t1-intl');
    expect(resolveWorkspaceChatTemplate(iran, 't1-intl')).toBe('default');
    expect(canonicalChatTemplateId('iran', 't2-intl')).toBeNull();
  });

  it('read what their renderer reads, and the logo direction (no other template does)', () => {
    expect(CHAT_TEMPLATE_OPTIONS['t1-intl']).toEqual(['logoDirection', ...CHAT_TEMPLATE_OPTIONS.t1]);
    expect(CHAT_TEMPLATE_OPTIONS['t2-intl']).toEqual(['logoDirection', ...CHAT_TEMPLATE_OPTIONS.t2]);
    expect(CHAT_TEMPLATE_OPTION_KEYS).toContain('logoDirection');
    for (const id of Object.keys(CHAT_TEMPLATE_OPTIONS) as Array<keyof typeof CHAT_TEMPLATE_OPTIONS>) {
      expect(CHAT_TEMPLATE_OPTIONS[id].includes('logoDirection'), id).toBe(id === 't1-intl' || id === 't2-intl');
    }
    expect(chatTemplateOptionDefaults('t1-intl')).toMatchObject({ logoDirection: 'thread', navStyle: 'vb', prechatMode: 'card' });
    expect(chatTemplateOptionDefaults('t2-intl')).toMatchObject({ logoDirection: 'thread', csat: true, transcriptEmail: true });
  });

  it('logo direction: code default thread, the Super Admin\'s brand default, the workspace\'s own over it', () => {
    const c = resolveChatTemplateCatalog('international', {
      items: { 't1-intl': { enabled: true, options: { logoDirection: 'open' } }, 't2-intl': { enabled: true } },
    });
    expect(c.entries.find((e) => e.id === 't1-intl')!.options.logoDirection).toBe('open');
    expect(resolveChatTemplateOptions(c, 't1-intl', {}).logoDirection).toBe('open');
    expect(resolveChatTemplateOptions(c, 't1-intl', { logoDirection: 'thread' }).logoDirection).toBe('thread');
    expect(resolveChatTemplateOptions(c, 't2-intl', {}).logoDirection).toBe('thread');
    expect(resolveChatTemplateOptions(c, 't2-intl', { logoDirection: 'open' }).logoDirection).toBe('open');
    // A stored value that is not a direction reads as the level above.
    expect(resolveChatTemplateOptions(c, 't1-intl', { logoDirection: 'sideways' }).logoDirection).toBe('open');
    expect(readTemplateOptions({ logoDirection: 'OPEN' }, ['logoDirection'])).toEqual({});
    // intl itself does not read it (its launcher and footer stay Thread).
    expect(resolveChatTemplateOptions(c, 'intl', { logoDirection: 'open' })).toEqual({ csat: true });
  });

  it('a save with a direction that is not one is refused by name; a good one is kept', () => {
    expect(cleanTemplateOptionsInput({ logoDirection: 'sideways' }, CHAT_TEMPLATE_OPTIONS['t1-intl']))
      .toEqual({ ok: false, problem: 'invalid_template_options', key: 'logoDirection' });
    expect(cleanTemplateOptionsInput({ logoDirection: 'open', navMode: 'icon' }, CHAT_TEMPLATE_OPTIONS['t1-intl']))
      .toEqual({ ok: true, value: { logoDirection: 'open', navMode: 'icon' } });
    // Dropped (not refused) for a template that does not read it.
    expect(cleanTemplateOptionsInput({ logoDirection: 'open' }, CHAT_TEMPLATE_OPTIONS.t1)).toEqual({ ok: true, value: {} });
    expect(cleanChatTemplateCatalogInput('international', {
      defaultId: 'intl',
      templates: [{ id: 't2-intl', enabled: true, options: { logoDirection: 'diagonal' } }],
    }, null)).toMatchObject({ ok: false, problem: 'invalid_template_options', id: 't2-intl' });
    const saved = cleanChatTemplateCatalogInput('international', {
      defaultId: 't1-intl',
      templates: [{ id: 't1-intl', enabled: true, options: { logoDirection: 'open' } }],
    }, null);
    expect(saved).toEqual({ ok: true, value: { default: 't1-intl', items: { 't1-intl': { enabled: true, options: { logoDirection: 'open' } } } } });
  });

  it('the server resolver: the International skins only with the catalog on', () => {
    expect(resolveEditionWidgetTemplateId('international', 't1-intl')).toBe('intl');
    expect(resolveEditionWidgetTemplateId('iran', 't1-intl')).toBe('default');
    const on = resolveChatTemplateCatalog('international', { items: { 't2-intl': { enabled: true } } });
    expect(resolveEditionWidgetTemplateId('international', 't2-intl', on)).toBe('t2-intl');
  });
});
