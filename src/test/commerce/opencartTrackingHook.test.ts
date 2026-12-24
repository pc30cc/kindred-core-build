/**
 * docs/commerce/OPENCART.md §8 tells other extensions how to supply shipment
 * tracking. A storefront loads only the events whose registered trigger
 * starts with `catalog/`, and listens to them without that first segment
 * (as this extension's own `catalog/view/common/footer/after` shows), so the
 * documented trigger is `catalog/` + the event the extension fires.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { respokText } from '../../../scripts/build/pluginEdition.mjs';

const root = join(__dirname, '..', '..', '..');
const read = (...parts: string[]) => readFileSync(join(root, ...parts), 'utf8');

const fired = ['oc3/Oc3Platform.php', 'oc4/Oc4Platform.php'].map(
  (file) => read('plugins', 'webyar-opencart', file).match(/->trigger\('([^']+)', \[&\$order, &\$shipments\]\)/)?.[1] ?? '',
);
const section = read('docs', 'commerce', 'OPENCART.md').split(/^## /m).find((s) => s.startsWith('8. Tracking')) ?? '';
const documented = [...section.matchAll(/[a-z/]*(?:webyar|respok)\/order\/tracking/g)].map((m) => m[0]);

describe('the shipment tracking hook of the OpenCart extension', () => {
  it('fires one event on both OpenCart versions', () => {
    expect(fired[0]).toMatch(/^[a-z]+\/order\/tracking$/);
    expect(fired[1]).toBe(fired[0]);
  });

  it('is documented with the trigger a storefront loads, for both packages', () => {
    expect([...new Set(documented)].sort()).toEqual([`catalog/${respokText(fired[0])}`, `catalog/${fired[0]}`].sort());
  });
});
