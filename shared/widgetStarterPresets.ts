/**
 * Example content for the PLATFORM'S OWN widget (the one on webyar.ai or
 * respok.app), one set per edition: what "fill with examples" puts in the
 * Appearance editor's DRAFT, for the owner to read, change and save.
 * docs/visitor-widget/P1.md §4.
 *
 * Never written by a migration, never a default in the Super Admin's catalog,
 * and offered in the platform's own workspace only (GET
 * /api/widget-settings/:ws/templates `starterExamples`): a customer's
 * visitors must never read the platform's own topics.
 *
 * Pure: no I/O.
 */
import type { Edition } from './edition.js';
import type { ChatTemplateTopic } from './chatTemplateCatalog.js';

export interface WidgetStarterPreset {
  /** The language the examples are written in. */
  locale: 'fa' | 'en' | 'tr';
  topics: ChatTemplateTopic[];
  askExamples: string[];
}

/**
 * The first of an edition's sets is used when the asked language has none.
 * The assistant's chip works while the AI answers visitors and the demo's
 * once the workspace or the brand has a booking link (widgetBooking.ts); until
 * then each starts a conversation with the
 * team under its `fallback` (chatTemplateCatalog.ts visitorTopics).
 */
const PRESETS: Readonly<Record<Edition, readonly WidgetStarterPreset[]>> = {
  iran: [
    {
      locale: 'fa',
      topics: [
        { label: 'تعرفه‌ها', icon: 'card' },
        { label: 'آزمایش دستیار هوشمند', icon: 'chat', kind: 'ai', fallback: 'گفتگو با پشتیبانی' },
        { label: 'راهنمای نصب', icon: 'help' },
        { label: 'درخواست مشاوره', icon: 'clock', kind: 'link', booking: true, fallback: 'گفتگو برای مشاوره' },
      ],
      askExamples: ['چطور ویجت را روی سایتم نصب کنم؟', 'فرق پلن‌ها چیست؟'],
    },
  ],
  international: [
    {
      locale: 'en',
      topics: [
        { label: 'Plans & Pricing', icon: 'card' },
        { label: 'Try AI Assistant', icon: 'chat', kind: 'ai', fallback: 'Talk to support' },
        { label: 'Installation Guide', icon: 'help' },
        { label: 'Book a Demo', icon: 'clock', kind: 'link', booking: true, fallback: 'Ask about a demo' },
      ],
      askExamples: ['How do I add the widget to my site?', 'What is the difference between the plans?'],
    },
    {
      locale: 'tr',
      topics: [
        { label: 'Planlar ve fiyatlar', icon: 'card' },
        { label: 'Yapay zekâyı deneyin', icon: 'chat', kind: 'ai', fallback: 'Desteğe yazın' },
        { label: 'Kurulum rehberi', icon: 'help' },
        { label: 'Demo talep edin', icon: 'clock', kind: 'link', booking: true, fallback: 'Demo hakkında sorun' },
      ],
      askExamples: ['Widget’ı siteme nasıl eklerim?', 'Planlar arasındaki fark nedir?'],
    },
  ],
};

/** The edition's examples in `locale`, else in its first language. A new copy every time: it goes into a draft. */
export function widgetStarterPreset(edition: Edition | null | undefined, locale: string | null | undefined): WidgetStarterPreset {
  const sets = PRESETS[edition ?? 'iran'];
  const base = String(locale || '').toLowerCase().split('-')[0];
  const found = sets.find((p) => p.locale === base) ?? sets[0];
  return { locale: found.locale, topics: found.topics.map((topic) => ({ ...topic })), askExamples: [...found.askExamples] };
}
