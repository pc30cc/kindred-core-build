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
