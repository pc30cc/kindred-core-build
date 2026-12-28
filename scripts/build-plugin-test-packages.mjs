#!/usr/bin/env node
/**
 * Unsigned packages of the WooCommerce and OpenCart plugins, of both
 * editions, for a disposable test store:
 *
 *   node scripts/build-plugin-test-packages.mjs [<folder>]      (default: .plugin-packages/, not in git)
 *
 *   <folder>/webyar-woocommerce.zip, respok-woocommerce.zip and their manifests
 *   <folder>/opencart/4.1/webyar.ocmod.zip, 3.0/webyar-oc3.ocmod.zip, manifest.json and the RESPOK three
 *
 * Built from the source as it is, whatever is published. It never writes into
 * public/downloads, which is what the sites serve and only the release host
 * renews (docs/visitor-widget/P4.md, "Releasing the plugins"). Nothing here is
 * signed, so no installed plugin takes one as an update.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageOpenCart } from './build-opencart-plugin-zip.mjs';
import { packageWooCommerce } from './build-woocommerce-plugin-zip.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const TEST_PACKAGES_DIR = join(ROOT, '.plugin-packages');

/** What this script writes, below the folder: a folder given by hand may hold other things. */
const WRITES = ['webyar-woocommerce.zip', 'webyar-woocommerce.json', 'respok-woocommerce.zip', 'respok-woocommerce.json', 'opencart'];

export function buildPluginTestPackages(outDir = TEST_PACKAGES_DIR, log = console) {
  const served = join(ROOT, 'public');
  if (outDir === ROOT || outDir === served || `${outDir}${sep}`.startsWith(`${served}${sep}`)) {
    throw new Error('test packages never go where the site serves its downloads from');
  }
  for (const name of WRITES) rmSync(join(outDir, name), { recursive: true, force: true });
  mkdirSync(join(outDir, 'opencart'), { recursive: true });
  // What they warn about, a manifest without a signature, is what is asked for here.
  const quiet = { log: () => {}, warn: () => {} };
  const built = ['iran', 'respok'].flatMap((edition) => {
    const woo = packageWooCommerce({ edition, outDir, log: quiet });
    const oc = packageOpenCart({ edition, outDir: join(outDir, 'opencart'), log: quiet });
    return [{ file: woo.zip, version: woo.version }, { file: oc.oc4, version: oc.version }, { file: oc.oc3, version: oc.version }];
  });
  for (const { file, version } of built) log.log(`[plugin-test-packages] ${version} (unsigned): ${file}`);
  return built;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) buildPluginTestPackages(process.argv[2] ? resolve(process.argv[2]) : undefined);
