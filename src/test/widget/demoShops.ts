/**
 * The recommended configurations of the two demonstration shops
 * (docs/visitor-widget/demo/webyar.json, respok.json), for the tests that hold
 * them to the product's own rules. The ids that exist only once something is
 * made in a panel are written `{{flow.returns}}`; `withIds` puts them in.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CATALOG_PROVIDERS, SUGGESTED_MODELS } from '../../../shared/ai/modelCatalog';
import type { ChatTemplateOptions } from '../../../shared/chatTemplateCatalog';
import type { Edition } from '../../../shared/edition';
import type { FlowDocument } from '../../../shared/widgetFlows';
import type { FormDocument, FormPlacement } from '../../../shared/widgetForms';
import type { HomeCard } from '../../../shared/widgetHomeCards';
import type { CouponInput } from '../../../shared/widgetShop';
import type { VisitorLanguagePolicy } from '../../../shared/visitorLanguages';
import type { ChatWidgetTemplateId } from '../../../shared/widgetTemplates';

export const DEMO_SHOPS = ['webyar', 'respok'] as const;
export type DemoShopName = (typeof DEMO_SHOPS)[number];

export interface DemoShop {
  about: string;
  edition: Edition;
  locale: 'fa' | 'en';
  super_admin: {
    template: ChatWidgetTemplateId;
    plan_switches: string[];
    visitor_languages: VisitorLanguagePolicy;
    visitor_mail_languages: boolean;
  };
  departments: Record<string, { name: string }>;
  article_category: { name: string; slug: string; locale: string };
  articles: Array<{ slug: string; locale: string; status: string; title: string; excerpt: string; content: string }>;
  prechat: Record<string, unknown>;
  forms: Record<string, { placement: FormPlacement; name: string; enabled: boolean; document: FormDocument }>;
  flows: Record<string, { name: string; draft: FlowDocument }>;
  settings: Record<string, unknown> & { widget_template_id: ChatWidgetTemplateId; widget_template_options: ChatTemplateOptions; home_cards: HomeCard[] };
  coupons: CouponInput[];
  ai_agent: { enabled: boolean; mode: string };
  ai_answer_languages: { enabled: boolean; languages: string[] | null };
}

export type DemoIds = Record<'department' | 'form' | 'flow', Record<string, string>>;

export const demoShopSource = (name: DemoShopName): string => readFileSync(resolve(__dirname, `../../../docs/visitor-widget/demo/${name}.json`), 'utf8');
export const demoShop = (name: DemoShopName): DemoShop => JSON.parse(demoShopSource(name)) as DemoShop;

/** Every AI vendor and model family the code knows, by name: no text for a customer carries one. (One vendor's id is a word of its own: its label stands for it.) */
export const AI_NAMES = new RegExp(`\\b(?:(?:${[...CATALOG_PROVIDERS.flatMap((p) => (p.id === 'together' ? [p.label] : [p.id, p.label]))].join('|')})\\b|(?:${[...new Set(SUGGESTED_MODELS.filter((m) => m.kind === 'chat').map((m) => m.id.split('-')[0]))].join('|')}))`, 'i');

/** A part of the file with its ids in; a name that is not in the file fails. */
export function withIds<T>(part: T, ids: DemoIds): T {
  const text = JSON.stringify(part).replace(/\{\{([^}]*)\}\}/g, (whole, inner: string) => {
    const [kind, key] = inner.split('.');
    const id = (ids as Record<string, Record<string, string> | undefined>)[kind]?.[key];
    if (!id) throw new Error(`${whole} is not in the file`);
    return id;
  });
  return JSON.parse(text) as T;
}
