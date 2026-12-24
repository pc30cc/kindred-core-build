/**
 * Whether a page's address contains what the owner wrote in a condition.
 *
 * An address is written as a person reads it (`/محصول/کفش`) and a browser
 * hands it percent-encoded (`/%D9%85%D8%AD…`): both sides are compared
 * readable, by the very rule a smart rule's "page address contains" follows
 * (src/lib/widget/smartEngine.ts). A part copied out of the encoded address,
 * cut anywhere, still counts too.
 */
import { evaluateAudienceGroup, type SmartEvalContext } from '../../src/lib/widget/smartEngine.js';

export function pageAddressContains(address: string | null | undefined, part: string): boolean {
  const url = String(address || '');
  return url.toLowerCase().includes(part.toLowerCase())
    || evaluateAudienceGroup(
      { match: 'all', conditions: [{ field: 'page_url', operator: 'contains', value: part }] },
      { page: { url } } as SmartEvalContext,
    );
}

/**
 * An address as a person reads it, for a text people or a model read: what
 * readableAddress() of smartEngine.ts makes of it. A run that cannot be
 * decoded (a cut address) stays as it is, and so do separators, control
 * characters and every kind of line break: an address never brings a line of
 * its own into the text.
 */
export function readablePageAddress(address: string): string {
  return address.replace(/(?:%[2-9a-f][0-9a-f])+/gi, (run) => {
    try { return decodeURI(run).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, encodeURIComponent); } catch { return run; }
  });
}
