/**
 * What the platform's own settings accept, one rule per kind of field, for
 * the server's check of a save and the page's word at the field: an address
 * is an https one, a colour is `#RRGGBB`, a tile address can be drawn, a
 * smallest zoom is not above the largest.
 *
 * A value stored before a rule existed stays as it is until it is edited
 * (`changedFieldProblems`), so a page with an old value can still be saved.
 */
import { WIDGET_COLOR_PATTERN } from './widgetColor.js';
import { unknownTilePlaceholders } from './mapTiles.js';

/** Why a field was refused. The words are the panel's (`adminPages.refusedFields.problems`). */
export const FIELD_PROBLEM_CODES = [
  'invalid', 'required', 'too_short', 'too_long', 'too_small', 'too_big',
  'email', 'phone', 'address', 'https_address', 'web_address', 'domain', 'color',
  'tile_address', 'tile_placeholder', 'zoom_order', 'threshold_order', 'version', 'support_link',
] as const;
export type FieldProblemCode = (typeof FIELD_PROBLEM_CODES)[number];

/** One refused field of a request: its name, why, and the limit it passed. */
export interface FieldProblem {
  field: string;
  code: FieldProblemCode;
  limit?: number;
}

function parsed(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** A web address with a host and nothing hidden in it (no sign-in part). */
export function isWebAddress(value: string): boolean {
  const url = parsed(value);
  return !!url && /^https?:\/\//i.test(value) && !!url.hostname && !url.username && !url.password;
}

/** An https address; http only on the machine itself (a local install). */
export function isHttpsAddress(value: string): boolean {
  if (!isWebAddress(value)) return false;
  const { protocol, hostname } = parsed(value)!;
  const local = hostname === 'localhost' || hostname === '127.0.0.1';
  return local || (protocol === 'https:' && hostname.includes('.'));
}

/** A bare domain ("example.com"): no scheme, no path. */
export function isDomainName(value: string): boolean {
  return /^(?=.{1,253}$)(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+\p{L}[\p{L}\p{N}-]{0,61}[\p{L}\p{N}]$/iu.test(value) || value === 'localhost';
}

/** What is wrong with a map tile address: null when a map can draw it, and when it is empty (no map). */
export function tileAddressProblem(value: string): FieldProblemCode | null {
  const template = value.trim();
  if (!template) return null;
  if (unknownTilePlaceholders(template).length) return 'tile_placeholder';
  const complete = ['z', 'x', '-?y'].every((name) => new RegExp(`\\{ *${name} *\\}`).test(template));
  // The panel's own host may serve the tiles ("/tiles/{z}/{x}/{y}.png").
  const address = template.replace(/\{[^{}]*\}/g, '0');
  const served = /^\/(?!\/)/.test(address) || isHttpsAddress(address);
  return complete && served ? null : 'tile_address';
}

const httpsAddress = (value: string): FieldProblemCode | null => (isHttpsAddress(value) ? null : 'https_address');
const webAddress = (value: string): FieldProblemCode | null => (isWebAddress(value) ? null : 'web_address');
const color = (value: string): FieldProblemCode | null => (WIDGET_COLOR_PATTERN.test(value) ? null : 'color');

/** The rule of every platform setting that has one, by its column's name. */
const RULES: Readonly<Record<string, (value: string) => FieldProblemCode | null>> = {
  // platform_domains
  primary_domain: (value) => (isDomainName(value) ? null : 'domain'),
  canonical_base_url: httpsAddress,
  app_base_url: httpsAddress,
  api_base_url: httpsAddress,
  public_base_url: httpsAddress,
  help_center_base_url: httpsAddress,
  // platform_branding
  primary_color: color,
  secondary_color: color,
  pwa_background_color: color,
  // widget_platform_settings
  widget_loader_base_url: httpsAddress,
  widget_asset_base_url: httpsAddress,
  widget_public_base_url: httpsAddress,
  widget_api_base_url: httpsAddress,
  // The page warns of http here and takes it.
  powered_by_url: webAddress,
  alert_webhook_url: webAddress,
};

/** What is wrong with one platform setting as typed; null when nothing is, and when it is empty. */
export function platformFieldProblem(field: string, value: unknown): FieldProblemCode | null {
  const text = typeof value === 'string' ? value.trim() : '';
  return (text && RULES[field]?.(text)) || null;
}

/** The refused fields of a save, those left as they are stored not counted. */
export function changedFieldProblems(
  patch: Readonly<Record<string, unknown>>,
  stored: Readonly<Record<string, unknown>> | null | undefined,
): FieldProblem[] {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  return Object.keys(patch).flatMap((field) => {
    const code = platformFieldProblem(field, patch[field]);
    return code && text(patch[field]) !== text(stored?.[field]) ? [{ field, code }] : [];
  });
}
