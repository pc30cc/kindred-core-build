/**
 * The language of a mail to a visitor beyond the region's own
 * (docs/visitor-widget/P2E.md §8.2, owner decision 8), and its words.
 *
 * Off by default (`widget_edition_settings.visitor_mail_languages`, migration
 * 449e, per edition: Super Admin → Widget settings → Visitor languages), and
 * then only for a workspace whose plan has `visitor_mail_languages`. It
 * only ever adds: `visitorMailLanguage` answers null wherever today's choice
 * (resolveEmailScope) should stand, which is also what anything unreadable
 * means. A visitor whose language the region has costs no read here.
 */
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { resolveVisitorLanguage, visitorLanguage } from '../../shared/visitorLanguages.js';
import { VISITOR_MAIL_LANGUAGES_KEY } from '../../shared/visitorWidgetPlanKeys.js';
import { VISITOR_MAIL_WORDS, type VisitorMailWordLocale, type VisitorMailWords } from '../../shared/visitorMailWords.js';
import { VISITOR_EMAIL_SLUGS } from './email/visitorMail.js';
import { escapeHtml } from './notificationEmail/unsubscribe.js';
import { getPlatformAllowedLocales, getPlatformEditionOrNull } from './platformRegion.js';
import { resolveWidgetCapability } from './widget/entitlements.js';
import { readEditionVisitorLanguages, readVisitorMailSwitch, visitorPackWords } from './widget/visitorLanguages.js';

/** The mail's words in a registry language: the table's (en, fa, tr) or its pack's; null when this server has none. */
export function visitorMailWords(id: unknown): VisitorMailWords | null {
  const language = visitorLanguage(id)?.id;
  if (!language) return null;
  return VISITOR_MAIL_WORDS[language as VisitorMailWordLocale] ?? (visitorPackWords(language, 'mail') as VisitorMailWords | null);
}

/**
 * The first of `candidates` (today's order: what the widget spoke, its fixed
 * language, the browser's) that is Published, beyond the
 * region's languages, and has a template and words. A language of the
 * region's stops the search: today's code writes that mail. Never throws.
 */
export async function visitorMailLanguage(
  config: ServerConfig,
  input: { workspaceId: string; slug: string; candidates: readonly unknown[] },
): Promise<string | null> {
  if (!VISITOR_EMAIL_SLUGS.includes(input.slug)) return null;
  try {
    const region = await getPlatformAllowedLocales(config);
    const wanted: string[] = [];
    for (const candidate of input.candidates) {
      if (region.includes(String(candidate || '').toLowerCase().split(/[-_]/)[0])) break;
      const id = resolveVisitorLanguage(candidate);
      if (id && !wanted.includes(id) && visitorMailWords(id)) wanted.push(id);
    }
    if (!wanted.length) return null;
    const edition = await getPlatformEditionOrNull(config);
    if (!edition || !(await readVisitorMailSwitch(config, edition)).enabled) return null;
    if (!await resolveWidgetCapability(config, input.workspaceId, VISITOR_MAIL_LANGUAGES_KEY)) return null;
    const { policy } = await readEditionVisitorLanguages(config, edition);
    const published = wanted.filter((id) => policy.enabled.includes(id));
    if (!published.length) return null;
    const { data, error } = await getServiceClient(config)
      .from('email_templates')
      .select('locale')
      .is('workspace_id', null)
      .eq('edition', edition)
      .eq('slug', input.slug)
      .eq('is_active', true)
      .in('locale', published);
    if (error) throw new Error(error.message);
    const rows = new Set(((data ?? []) as Array<{ locale: string }>).map((row) => row.locale));
    return published.find((id) => rows.has(id)) ?? null;
  } catch (err) {
    console.warn('[visitor-mail] language not decided, the region\'s stands:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

/**
 * The closing line of a visitor's mail: why it came and, with a link, the way
 * out. A right to left pack language keeps the site's address in one piece
 * (isolates: the footer of the layout keeps text and links only).
 */
export function visitorMailFooter(language: string, site: string, stopUrl: string | null): { html: string; text: string } {
  const words = visitorMailWords(language) ?? VISITOR_MAIL_WORDS.en;
  const isolate = language !== 'fa' && visitorLanguage(language)?.dir === 'rtl';
  const why = words.why.split('{site}').join(isolate ? `\u2068${site}\u2069` : site);
  return stopUrl
    ? {
      html: `<p>${escapeHtml(why)} <a href="${escapeHtml(stopUrl)}">${escapeHtml(words.stop)}</a></p>`,
      text: `${why}\n${words.stop}: ${stopUrl}`,
    }
    : { html: `<p>${escapeHtml(why)}</p>`, text: why };
}
