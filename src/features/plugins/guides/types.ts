/**
 * The set-up guide of a plugin: everything someone needs to install it,
 * connect it, switch it off, remove it and put it right, in one language.
 *
 * One file per plugin and language (guides/<locale>/<plugin>.ts), loaded only
 * with that plugin's page, so none of it weighs on the panel's start.
 *
 * TEXT RULES
 *   - Inline marks, and no HTML: `**Save**` for a button, a menu or a field
 *     as it is written on the screen; `` `code` `` for what is typed or
 *     copied (addresses, tokens, folders; shown left to right with Latin
 *     digits); `[text](https://…)` for a page outside our panel.
 *   - Our own name and addresses only as tokens: `{{brand}}`,
 *     `{{brandLatin}}`, `{{brandPlugin}}`, `{{supportEmail}}`, `{{siteUrl}}`,
 *     and the page's own: see `PluginGuideParams`.
 *   - Only what is true of the code. A limit is said as a limit.
 */

/** The plugins that have a guide: every plugin of the catalogue that can be connected. */
export const GUIDE_PLUGIN_IDS = [
  'telegram',
  'bale',
  'whatsapp',
  'instagram',
  'x',
  'gmail',
  'yahoomail',
  'woocommerce',
  'whmcs',
  'opencart',
] as const;
export type GuidePluginId = (typeof GUIDE_PLUGIN_IDS)[number];

/** The live piece of the panel a step holds: the form, the addresses to copy, the download. */
export type GuideSlot = 'download' | 'address' | 'connect' | 'webhook';

export interface GuideNote {
  title: string;
  body: string;
}

export interface GuideStep {
  title: string;
  /** What to do, one action each, in order. */
  body?: readonly string[];
  /** The same step on different versions of the other side (OpenCart 4.1 and 3.0.5). */
  variants?: readonly { label: string; body: readonly string[] }[];
  slot?: GuideSlot;
}

export interface PluginGuide {
  /** What it brings to the business, for someone deciding. Three or four. */
  benefits: readonly GuideNote[];
  /** What has to be ready before the first step. */
  requirements: readonly string[];
  /** From nothing to the first message (or the first answer from the store). */
  steps: readonly GuideStep[];
  /** How to see that it works. */
  check: readonly string[];
  /** What switching it off stops, and what stays. */
  turnOff: readonly string[];
  /** What removing it ends, what stays, and what is left to do on the other side. */
  remove: readonly string[];
  /** Stores only: how the package on the shop's site is updated, by itself and by hand. */
  update?: readonly string[];
  /** Stores only: how to hide the chat on the shop and keep the connection. */
  hideChat?: readonly string[];
  /** Stores with products only: product cards, the cart and discount codes in the chat (shared/widgetShop.ts). */
  shopInChat?: readonly string[];
  /** What it does not do, and the other side's own limits. */
  limits: readonly string[];
  /** What is read, what is kept and where. */
  privacy: readonly string[];
  /** Something is wrong: what is seen, then why and what to do. */
  problems: readonly GuideNote[];
  faq: readonly GuideNote[];
}

/**
 * Tokens a guide may use beside the brand's own. The stores' names are those
 * the package shows in the shop's admin, per edition
 * (src/components/plugins/pluginDownloads.ts).
 */
export interface PluginGuideParams {
  /** This panel's address, what the WordPress plugin asks for. */
  appUrl?: string;
  /** The package's name in the shop's admin menu. */
  label?: string;
  /** The same in a shop whose admin is in English. */
  labelLatin?: string;
  /** The WHMCS addon's name in Addon Modules. */
  addon?: string;
  /** The OpenCart module's full name in the modules list. */
  module?: string;
  /** The folder the package adds (WHMCS), or its code (OpenCart, WordPress). */
  folder?: string;
  code?: string;
}
