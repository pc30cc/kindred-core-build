/**
 * The registry names the version the panel compares a connected store with
 * (`latest_version`, "a newer version is ready"). It must be the package the
 * brand's own downloads serve, or every shop is told to update to a version
 * that does not exist.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { getPluginDefinition } from '../../../server/plugins/registry.js';

const MANIFESTS: Array<[plugin: string, brand: string, file: string]> = [
  ['woocommerce', 'WebYar', 'webyar-woocommerce.json'],
  ['woocommerce', 'RESPOK', 'respok-woocommerce.json'],
  ['whmcs', 'WebYar', 'webyar-whmcs.json'],
  ['whmcs', 'RESPOK', 'respok-whmcs.json'],
  ['opencart', 'WebYar', 'opencart/manifest.json'],
  ['opencart', 'RESPOK', 'opencart/respok-manifest.json'],
];

describe('the store plugins’ versions', () => {
  it.each(MANIFESTS)('%s is the version %s publishes', (plugin, _brand, file) => {
    const published = JSON.parse(readFileSync(`public/downloads/${file}`, 'utf8')) as { version: string };
    expect(getPluginDefinition(plugin)?.version).toBe(published.version);
  });
});
