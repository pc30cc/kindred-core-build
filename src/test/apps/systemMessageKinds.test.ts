/**
 * Every native operator app writes every system kind the server writes.
 *
 * The apps cannot be built on this machine, so this reads their localizers'
 * sources: each needs a case for every kind in SYSTEM_MESSAGE_KINDS
 * (shared/systemMessages.ts), or a row of that kind prints its stored
 * English body ("Sara closed the conversation", "Rated 4/5") in a Persian
 * app. They lacked conversation_closed, support_rating and the requester
 * card; windows-native's list printed the body for every kind. Until a
 * release ships these, the server writes `body` in the operator's language
 * (server/services/operatorSystemText.ts).
 *
 * The inactivity close (migration 284) ships without an app release: its
 * line is a `conversation_closed` row without a name (agent_name null), so
 * every app's nameless branch prints "The conversation was closed"; no new
 * kind, which a released app would print as its stored English body.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { SYSTEM_MESSAGE_KINDS } from '../../../shared/systemMessages';
import enLocale from '@/i18n/locales/en';
import faLocale from '@/i18n/locales/fa';
import trLocale from '@/i18n/locales/tr';

type InboxCopy = { inbox: Record<string, string> };
const [en, fa, tr] = [enLocale, faLocale, trLocale] as unknown as InboxCopy[];

const LOCALIZERS: Record<string, { file: string; strings: string[] }> = {
  ios: {
    file: 'ios/Webyar/Sources/Localization/SystemMessageText.swift',
    strings: ['ios/Webyar/Sources/Localization/Strings.swift'],
  },
  android: {
    file: 'android/app/src/main/kotlin/com/platform/app/i18n/SystemMessageText.kt',
    strings: [
      'android/app/src/main/kotlin/com/platform/app/i18n/Strings.kt',
      'android/app/src/main/kotlin/com/platform/app/i18n/StringsManual.kt',
    ],
  },
  macos: {
    file: 'macos/Webyar/Core/Inbox/NotificationRules.swift',
    // The Mac bundles windows-native's table (macos Strings.swift).
    strings: ['windows-native/src/Webyar.Core/Localization/strings.json'],
  },
  windows: {
    file: 'windows/src/renderer/src/lib/format.ts',
    strings: ['windows/src/renderer/src/i18n/strings.json'],
  },
  windowsNative: {
    file: 'windows-native/src/Webyar.Core/Inbox/SystemText.cs',
    strings: ['windows-native/src/Webyar.Core/Localization/strings.json'],
  },
};

const read = (path: string) => readFileSync(path, 'utf8');

describe('native localizers know every system kind', () => {
  for (const [app, { file }] of Object.entries(LOCALIZERS)) {
    it(`${app}: a case for each of SYSTEM_MESSAGE_KINDS`, () => {
      const src = read(file);
      const missing = SYSTEM_MESSAGE_KINDS.filter((kind) => !src.includes(`"${kind}"`) && !src.includes(`'${kind}'`));
      expect(missing, `${file} has no case for`).toEqual([]);
    });

    it(`${app}: treats 'a colleague' as no name`, () => {
      expect(read(file).toLowerCase(), file).toContain('a colleague');
    });
  }

  it('the inactivity close adds no kind: its line is a nameless conversation_closed', () => {
    expect(SYSTEM_MESSAGE_KINDS).toContain('conversation_closed');
    expect(SYSTEM_MESSAGE_KINDS.filter((kind) => /inactiv|idle|auto|quiet/.test(kind))).toEqual([]);
  });

  for (const [app, { file }] of Object.entries(LOCALIZERS)) {
    it(`${app}: conversation_closed without a name prints the nameless sentence`, () => {
      const src = read(file);
      const at = src.search(/["']conversation_closed["']/);
      expect(at, file).toBeGreaterThan(-1);
      const branch = src.slice(at, at + 400);
      // It reads the closer's name, and has the sentence for none.
      expect(branch, file).toContain('agent_name');
      expect(branch, file).toMatch(/sysClosed(?!By)\b/);
      expect(branch, file).toMatch(/sysClosedBy/);
    });
  }

  it('a thread that draws no requester card prints its stored details (macOS, Electron)', () => {
    // iOS, Android and windows-native draw the card from metadata; these two
    // print the row, and the stored body is the card's full text (requester.ts).
    expect(read('macos/Webyar/Features/Chat/ChatModel.swift')).toMatch(/"platform_support_requester"[\s\S]{0,200}side == \.system && !isRequesterCard \? \(SystemText\.of/);
    expect(read('windows/src/renderer/src/features/chat/ChatPane.tsx')).toMatch(/'platform_support_requester'[\s\S]{0,300}requesterCard \? m\.body : \(systemText\(/);
  });

  it('every app writes a rating\'s score in the reader\'s digits', () => {
    // The Persian sentence ends in a Persian ۵, so the score cannot be a Latin
    // digit. A desktop app's string table localizes a number, never a string.
    const FILLED: Record<string, RegExp> = {
      'ios/Webyar/Sources/Localization/Strings.swift': /func sysSupportRating\(_[\s\S]{0,600}?"\{score\}", with: Format\.number\(score, language: l\)/,
      'android/app/src/main/kotlin/com/platform/app/i18n/StringsManual.kt': /fun sysSupportRating\(l[\s\S]{0,400}?"\{score\}", Format\.number\(score, l\)/,
      'macos/Webyar/Core/Inbox/NotificationRules.swift': /"sysSupportRating", "score", score\)/,
      'windows/src/renderer/src/lib/format.ts': /'sysSupportRating', \{ score: formatNumber\(score, language\) \}/,
      'windows-native/src/Webyar.Core/Inbox/SystemText.cs': /"sysSupportRating", "score", score\)/,
    };
    expect(Object.keys(FILLED).filter((file) => !FILLED[file].test(read(file)))).toEqual([]);
  });

  it('every app reads the queue line from the operator\'s side', () => {
    for (const [app, { strings }] of Object.entries(LOCALIZERS)) {
      const copy = strings.map(read).join('\n');
      expect(copy, app).toContain('The visitor is waiting in the support queue');
      expect(copy, app).toContain('بازدیدکننده در صف پشتیبانی منتظر است');
      expect(copy, app).toContain('Ziyaretçi destek kuyruğunda bekliyor');
      expect(copy, app).not.toContain('You are in the queue');
    }
  });

  it('every app tells the two waits apart, in the dashboard\'s words', () => {
    // chatRouting.ts: routing_no_agent_available = nobody of the team online
    // (the visitor's sentence, as the dashboard shows it); routing_in_queue
    // with reason 'all_busy' = everyone at capacity.
    const PHRASES = [en.inbox['system.noAgentAvailable'], fa.inbox['system.noAgentAvailable'], tr.inbox['system.noAgentAvailable'],
      en.inbox['system.inQueueAllBusy'], fa.inbox['system.inQueueAllBusy'], tr.inbox['system.inQueueAllBusy']];
    for (const [app, { file, strings }] of Object.entries(LOCALIZERS)) {
      const copy = strings.map(read).join('\n');
      expect(PHRASES.filter((p) => !copy.includes(p)), app).toEqual([]);
      expect(copy, app).not.toContain('All our colleagues are currently busy');
      expect(read(file), app).toMatch(/"reason"\)?\s*(==|===)\s*"all_busy"|'reason'\)\s*===\s*'all_busy'/);
    }
  });

  it('the new sentences are the dashboard\'s, word for word', () => {
    const PHRASES = [
      'This conversation was transferred to {to}', 'This conversation was transferred', 'This conversation was unassigned',
      '{name} closed the conversation', 'The conversation was closed', 'Rated the conversation {score}/5',
      'این گفتگو به {to} منتقل شد', 'این گفتگو منتقل شد', 'این گفتگو از حالت واگذارشده خارج شد',
      '{name} گفتگو را بست', 'گفتگو بسته شد', 'به این گفتگو {score} از ۵ امتیاز داد',
      'Bu sohbet {to} kişisine aktarıldı', 'Bu sohbet aktarıldı', 'Bu sohbetin ataması kaldırıldı',
      '{name} sohbeti kapattı', 'Sohbet kapatıldı', 'Sohbete 5 üzerinden {score} puan verdi',
    ];
    for (const [app, { strings }] of Object.entries(LOCALIZERS)) {
      const copy = strings.map(read).join('\n');
      const missing = PHRASES.filter((p) => !copy.includes(p));
      expect(missing, app).toEqual([]);
    }
  });
});

describe('the inactivity close (migration 284) reuses conversation_closed, nameless', () => {
  it('no new kind: the apps print their nameless closed sentence for the system\'s line', async () => {
    expect([...SYSTEM_MESSAGE_KINDS]).toContain('conversation_closed');
    expect(SYSTEM_MESSAGE_KINDS.filter((k) => /inactiv|idle|auto/i.test(k))).toEqual([]);
    // Each localizer's nameless branch is the dashboard's 'The conversation was closed' (above).
    for (const [app, { strings }] of Object.entries(LOCALIZERS)) {
      expect(strings.map(read).join('\n'), app).toContain('The conversation was closed');
    }
  });

  it('the dashboard and the server\'s copy say the system closed it after a quiet period', async () => {
    const { systemMessageText } = await import('../../../shared/systemMessageText');
    const { operatorSystemText } = await import('../../../server/services/operatorSystemText');
    const line = { kind: 'conversation_closed', by: 'system', closed_reason: 'inactivity', agent_name: null, operator_name: 'Sara' };
    const t = (copy: InboxCopy) => (key: string) => copy.inbox[key.replace(/^inbox\./, '')] ?? key;
    expect(systemMessageText(line, t(en))).toBe('Closed automatically after a quiet period');
    expect(systemMessageText(line, t(fa))).toBe('گفتگو پس از مدتی بی‌پیامی به‌طور خودکار بسته شد');
    expect(systemMessageText(line, t(tr))).toBe('Bir süre mesajlaşılmadığı için otomatik kapatıldı');
    expect(operatorSystemText(line, 'fa')).toBe('گفتگو پس از مدتی بی‌پیامی به‌طور خودکار بسته شد');
    // Never the word for an idle operator.
    expect(fa.inbox['system.closedInactive']).not.toContain('بی‌فعالیت');
    // An operator's line keeps naming them.
    expect(systemMessageText({ kind: 'conversation_closed', agent_name: 'Sara', closed_reason: 'operator' }, t(en))).toBe('Sara closed the conversation');
  });
});

describe('windows-native list preview', () => {
  it('writes a system row from its kind before printing the body', () => {
    const display = read('windows-native/src/Webyar.Core/Inbox/Display.cs');
    const preview = display.slice(display.indexOf('public static string Preview('), display.indexOf('public static string AttachmentPreview('));
    expect(preview).toContain('last.SystemKind');
    expect(preview).toContain('SystemText.For(');
    expect(preview.indexOf('SystemText.For(')).toBeLessThan(preview.indexOf('OneLine(last.Body)'));
  });

  it('decodes system_meta on the list row', () => {
    const models = read('windows-native/src/Webyar.Core/Api/Models.cs');
    const record = models.slice(models.indexOf('public sealed record MessagePreview('), models.indexOf('public sealed record Conversation('));
    expect(record).toMatch(/JsonElement\? SystemMeta = null/);
  });
});
