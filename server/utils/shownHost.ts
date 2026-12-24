import { domainToUnicode } from 'node:url';

/**
 * A Persian domain as people write it, not as xn--…. Any other such name stays
 * as it is: its letters may only look like those of somebody else's.
 */
export function shownHost(host: string): string {
  const name = domainToUnicode(host);
  return name && name.split('.').every((label) => /^(?:[a-z0-9-]+|[\p{Script=Arabic}\p{Nd}\u200c-]+)$/u.test(label)) ? name : host;
}
