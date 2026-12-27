/**
 * The registry names the version the panel compares a connected store with
 * (`latest_version`, "a newer version is ready"). It must be the package the
 * brand's own downloads serve, or every shop is told to update to a version
 * that does not exist. The source may already be the next version, which
 * waits for the release host (docs/visitor-widget/P4.md); it is never older.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { isLaterVersion } from '../../../scripts/plugin-release-signature.mjs';
import { getPluginDefinition } from '../../../server/plugins/registry.js';

const MANIFESTS: Array<[plugin: string, brand: string, file: string]> = [
  ['woocommerce', 'WebYar', 'webyar-woocommerce.json'],
  ['woocommerce', 'RESPOK', 'respok-woocommerce.json'],
  ['whmcs', 'WebYar', 'webyar-whmcs.json'],
  ['whmcs', 'RESPOK', 'respok-whmcs.json'],
  ['opencart', 'WebYar', 'opencart/manifest.json'],
  ['opencart', 'RESPOK', 'opencart/respok-manifest.json'],
];

const SOURCES: Array<[plugin: string, file: string, version: RegExp]> = [
  ['woocommerce', 'plugins/webyar-woocommerce/webyar-woocommerce.php', /^ \* Version:\s+(\S+)$/m],
  ['woocommerce', 'plugins/webyar-woocommerce/webyar-woocommerce.php', /'WEBYAR_WC_VERSION', '([^']+)'/],
  ['woocommerce', 'plugins/webyar-woocommerce/readme.txt', /^Stable tag: (\S+)$/m],
  ['opencart', 'plugins/webyar-opencart/core/Protocol.php', /CONNECTOR_VERSION = '([^']+)'/],
];

describe('the store plugins’ versions', () => {
  it.each(SOURCES)('%s: %s is that version, or the next one', (plugin, file, version) => {
    const source = readFileSync(file, 'utf8').match(version)?.[1] ?? '';
    expect(source).toMatch(/^\d+\.\d+\.\d+$/);
    expect(isLaterVersion(getPluginDefinition(plugin)!.version, source), source).toBe(false);
  });

  it('the source names one version, and its notes in both languages', () => {
    const named = new Set(SOURCES.filter(([plugin]) => plugin === 'woocommerce').map(([, file, version]) => readFileSync(file, 'utf8').match(version)?.[1]));
    expect(named.size).toBe(1);
    const readme = readFileSync('plugins/webyar-woocommerce/readme.txt', 'utf8');
    for (const heading of ['Changelog', 'Changelog fa_IR']) {
      expect(readme.split(`== ${heading} ==`)[1]?.match(/^= (\S+) =$/m)?.[1], heading).toBe([...named][0]);
    }
  });

  it.each(MANIFESTS)('%s is the version %s publishes', (plugin, _brand, file) => {
    const published = JSON.parse(readFileSync(`public/downloads/${file}`, 'utf8')) as { version: string };
    expect(getPluginDefinition(plugin)?.version).toBe(published.version);
  });
});
