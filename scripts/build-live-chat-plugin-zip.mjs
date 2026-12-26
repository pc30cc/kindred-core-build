#!/usr/bin/env node
/**
 * Packages plugins/webyar-live-chat/ (the chat widget for WordPress) into a
 * ZIP WordPress installs, served from /downloads/ and offered in Settings →
 * Setup & Integrations → WordPress (src/pages/app/settings/IntegrationsPage.tsx).
 *
 * Two editions from the same source, as scripts/build/pluginEdition.mjs makes
 * them: public/downloads/webyar-live-chat.zip and respok-live-chat.zip. What
 * differs beside the names (addresses, mark, colours) is the other edition's
 * own copy in plugins/editions/respok/live-chat/.
 *
 * No update manifest and no updater in the plugin, unlike the WooCommerce one:
 * it is meant for the WordPress.org directory, which updates its plugins and
 * does not accept one that updates itself.
 *
 * Deterministic: sorted entries, one fixed date per version.
 *
 * Run:  node scripts/build-live-chat-plugin-zip.mjs
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedTimeFor } from './plugin-release-signature.mjs';
import { resolveBuildBrand } from './build/brand.mjs';
import { EDITION_CODE, pluginEditionsFor, transformTreeToRespok } from './build/pluginEdition.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_SLUG = EDITION_CODE.iran;
const SOURCE = join(ROOT, 'plugins', `${SOURCE_SLUG}-live-chat`);
const RESPOK_FILES = join(ROOT, 'plugins', 'editions', 'respok', 'live-chat');

/**
 * RESPOK's WordPress.org account, for its readme's Contributors. The source's
 * line names the Iran edition's account, which the renaming would only garble.
 */
const RESPOK_CONTRIBUTOR = 'respok';

/** Everything else in the source folder (.wordpress-org/) stays out of the package. */
const SHIP = [`${SOURCE_SLUG}.php`, 'uninstall.php', 'readme.txt', 'src', 'blocks', 'assets', 'languages'];

/**
 * The package's slug, the brand alone (owner, 2026-12-26): its folder, main
 * file, text domain and WordPress.org address. The download keeps its own name.
 */
export function liveChatSlug(edition) {
  return EDITION_CODE[edition];
}

function listFiles(dir) {
  return readdirSync(dir).sort().flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

/** Packages one edition into `outDir`; returns the file. Exported for the tests. */
export function packageLiveChat({ edition = 'iran', outDir = join(ROOT, 'public', 'downloads'), log = console } = {}) {
  const slug = liveChatSlug(edition);
  const work = mkdtempSync(join(tmpdir(), 'live-chat-zip-'));
  try {
    const stage = join(work, 'stage');
    for (const entry of SHIP) cpSync(join(SOURCE, entry), join(stage, SOURCE_SLUG, entry), { recursive: true });
    if (edition === 'respok') {
      transformTreeToRespok(stage, { files: { [slug]: RESPOK_FILES } });
      const readme = join(stage, slug, 'readme.txt');
      writeFileSync(readme, readFileSync(readme, 'utf8').replace(/^Contributors: .+$/m, `Contributors: ${RESPOK_CONTRIBUTOR}`));
    }

    const main = readFileSync(join(stage, slug, `${slug}.php`), 'utf8');
    const version = main.match(/^ \* Version:\s+(\d+(?:\.\d+)+)$/m)?.[1];
    const stable = readFileSync(join(stage, slug, 'readme.txt'), 'utf8').match(/^Stable tag: (.+)$/m)?.[1];
    if (!version || stable !== version || !main.includes(`_VERSION', '${version}' )`)) {
      throw new Error(`${slug}: the header's Version (${version}), the readme's Stable tag (${stable}) and the version constant must be the same`);
    }

    const time = fixedTimeFor(version);
    const files = listFiles(join(stage, slug)).map((file) => relative(stage, file));
    for (const file of files) utimesSync(join(stage, file), time, time);
    const built = join(work, `${slug}.zip`);
    execFileSync('zip', ['-X', '-q', '-D', built, ...files], { cwd: stage, stdio: 'inherit', env: { ...process.env, TZ: 'UTC' } });

    mkdirSync(outDir, { recursive: true });
    const out = join(outDir, `${slug}-live-chat.zip`);
    cpSync(built, out);
    log.log(`✅ WordPress chat plugin packaged: ${slug} v${version}`);
    return out;
  } finally {
    if (existsSync(work)) rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const edition of pluginEditionsFor(resolveBuildBrand(process.env))) packageLiveChat({ edition });
}
