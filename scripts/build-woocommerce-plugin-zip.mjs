#!/usr/bin/env node
/**
 * Packages plugins/webyar-woocommerce/ into a WordPress-installable ZIP at
 * public/downloads/webyar-woocommerce.zip, served statically by nginx (same
 * mechanism as public/widget/*) and downloaded from Plugins → WooCommerce
 * (src/components/plugins/WooCommerceConfigPanel.tsx) before a store is connected.
 *
 * Excludes dev-only content that must never ship to a WordPress site:
 * vendor/ (Composer, PHPUnit only), tests/, composer.json/.lock,
 * phpunit.xml.dist, .gitignore.
 *
 * Shells out to the system `zip` binary rather than adding an npm
 * dependency — available in this repo's Alpine build images (see
 * Dockerfile / Dockerfile.frontend, `apk add --no-cache zip`) and on
 * virtually every Linux/macOS dev machine.
 *
 * Deterministic: sorted entries, one fixed file date per version, no extra
 * attributes.
 *
 * Releases are signed (see scripts/plugin-release-signature.mjs): installed
 * stores offer and install an update only when
 * public/downloads/webyar-woocommerce.json.sig is an Ed25519 signature of the
 * manifest by the release key whose public half is built into the plugin
 * (src/Support/Updater.php UPDATE_PUBLIC_KEY, the same key as OpenCart), and
 * the downloaded zip matches the manifest's signed sha256 and size. The
 * manifest is signed on the release host, never here. Once a version is
 * signed its archive is frozen: a rebuild keeps the committed, signed files
 * (and warns if the source now differs — bump the version and sign again).
 * A source that is already the next version changes nothing here either: an
 * ordinary build (npm run build, the images) keeps serving the signed
 * release, and says that the next one waits. The release host builds it with
 * WEBYAR_WOOCOMMERCE_REBUILD=1, then signs it (scripts/sign-plugin-releases.mjs).
 * An unsigned package to try out goes to a folder of its own:
 * scripts/build-plugin-test-packages.mjs.
 *
 * Two editions from the same source (scripts/build/pluginEdition.mjs), as
 * the client build's brand asks (scripts/build/brand.mjs):
 *   iran   → public/downloads/webyar-woocommerce.{zip,json}   (as always)
 *   respok → public/downloads/respok-woocommerce.{zip,json}   (renamed copy:
 *            folder/slug/text domain respok-woocommerce, REST namespace
 *            respok/v1, X-Platform-* headers, RESPOK texts and icon)
 *   both   → both.
 * WordPress rules both keep: the zip's single top folder is the slug, the
 * main file is <slug>/<slug>.php, the text domain is the slug, and
 * languages/<slug>-<locale>.mo matches it.
 *
 * Run:  node scripts/build-woocommerce-plugin-zip.mjs
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedTimeFor, isLaterVersion, readPublicKey, sha256File, signedManifest, verifyManifest } from './plugin-release-signature.mjs';
import { resolveBuildBrand } from './build/brand.mjs';
import { EDITION_CODE, pluginEditionsFor, transformTreeToRespok } from './build/pluginEdition.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_SLUG = 'webyar-woocommerce';
const PLUGIN_SRC = join(ROOT, 'plugins', PLUGIN_SLUG);
const OUT_DIR = join(ROOT, 'public', 'downloads');

/** The package slug (folder, main file, text domain, file names) of an edition. */
export function wooCommerceSlug(edition) {
  return `${EDITION_CODE[edition]}-woocommerce`;
}

// Files/dirs to ship — everything else in plugins/webyar-woocommerce/ is
// dev-only tooling (vendor/, tests/, composer.*, phpunit.xml.dist, .gitignore).
const SHIP = [
  `${PLUGIN_SLUG}.php`,
  'uninstall.php',
  'readme.txt',
  'src',
  'languages',
  'assets',
];

/**
 * What the installed plugin reads to learn a newer build exists.
 *
 * Generated from the plugin header in the SAME run that packages the zip, so
 * the advertised version can never drift from the archive beside it — which
 * is the one way a hand-maintained manifest always eventually fails, by
 * promising an update the download does not contain.
 *
 * `package` is written as a path-only URL on purpose: the plugin refuses any
 * download host other than the Web Yar URL its admin configured, and Web Yar
 * is self-hostable, so this file cannot know the host it will be served from.
 * The plugin resolves it against its own configured base.
 */
function readHeader(field, source) {
  const match = source.match(new RegExp(`^\\s*\\*\\s*${field}:\\s*(.+)$`, 'm'));
  return match ? match[1].trim() : '';
}

function pluginVersion() {
  const version = readHeader('Version', readFileSync(join(PLUGIN_SRC, `${PLUGIN_SLUG}.php`), 'utf8'));
  if (!/^[0-9]+(\.[0-9]+){0,3}$/.test(version)) {
    throw new Error(`Could not read a usable Version from the plugin header (got ${JSON.stringify(version)})`);
  }
  return version;
}

/** The manifest body (exact bytes that get signed) for this zip, read from the staged (edition's) plugin. */
function manifestBody(pluginDir, slug, manifestFile, version, sha256, size) {
  const previous = previousManifest(manifestFile);
  const source = readFileSync(join(pluginDir, `${slug}.php`), 'utf8');
  let changelog = '';
  let changelogFa = '';
  let testedWordPress = '';
  const readme = join(pluginDir, 'readme.txt');
  if (existsSync(readme)) {
    testedWordPress = readFileSync(readme, 'utf8').match(/^Tested up to:\s*(.+)$/m)?.[1].trim() ?? '';
    const section = readFileSync(readme, 'utf8').split(/^==\s*Changelog\s*==$/m)[1];
    if (section) changelog = section.split(/^==/m)[0].trim();
    const sectionFa = readFileSync(readme, 'utf8').split(/^==\s*Changelog fa_IR\s*==$/m)[1];
    if (sectionFa) changelogFa = sectionFa.split(/^==/m)[0].trim();
  }

  const manifest = {
    slug,
    version,
    // Path only — the plugin resolves it against its configured Web Yar URL.
    package: `/downloads/${slug}.zip`,
    // What the plugin checks the downloaded archive against before WordPress
    // unpacks it; trusted only because the whole manifest is signed.
    sha256,
    size,
    requires: readHeader('Requires at least', source) || '6.0',
    requires_php: readHeader('Requires PHP', source) || '7.4',
    // The WordPress version, as the two above: WordPress shows it as its own
    // in the update details. The WooCommerce one is the plugin header's.
    tested: testedWordPress,
    homepage: readHeader('Plugin URI', source) || 'https://webyar.ai',
    description: readHeader('Description', source),
    changelog,
    changelog_fa: changelogFa,
    // Kept from the previous manifest while the version is unchanged, so a
    // rebuild of the same source produces the same bytes.
    last_updated: previous?.version === version && previous.last_updated ? previous.last_updated : new Date().toISOString(),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function previousManifest(manifestFile) {
  try {
    return JSON.parse(readFileSync(manifestFile, 'utf8'));
  } catch {
    return null;
  }
}
function listFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

function assertZipAvailable() {
  try {
    execFileSync('zip', ['-v'], { stdio: 'ignore' });
  } catch {
    throw new Error(
      "`zip` is not installed. Install it (e.g. `apt-get install zip` / `apk add zip` / `brew install zip`) and re-run — " +
      'this build step packages the WordPress plugin for download from Settings → Commerce.',
    );
  }
}

/**
 * Packages one edition into `outDir` (<slug>.zip + <slug>.json); returns
 * what it wrote or kept. Exported for the tests, which build into a temp dir.
 */
export function packageWooCommerce({ edition = 'iran', outDir = OUT_DIR, log = console } = {}) {
  if (!existsSync(PLUGIN_SRC)) {
    throw new Error(`Plugin source not found at ${PLUGIN_SRC}`);
  }
  assertZipAvailable();
  const version = pluginVersion();
  const slug = wooCommerceSlug(edition);
  const outFile = join(outDir, `${slug}.zip`);
  const manifestFile = join(outDir, `${slug}.json`);
  const sigFile = `${manifestFile}.sig`;

  const work = mkdtempSync(join(tmpdir(), 'webyar-wc-zip-'));
  const stageRoot = join(work, 'stage');
  const sourceStageDir = join(stageRoot, PLUGIN_SLUG);
  mkdirSync(sourceStageDir, { recursive: true });

  try {
    for (const entry of SHIP) {
      const src = join(PLUGIN_SRC, entry);
      if (!existsSync(src)) {
        // languages/ and assets/ may legitimately be empty/absent.
        if (entry === 'languages' || entry === 'assets') continue;
        throw new Error(`Expected plugin file/dir missing: ${src}`);
      }
      cpSync(src, join(sourceStageDir, entry), { recursive: true });
    }
    // The International edition: the same staged files, renamed and rewritten.
    if (edition === 'respok') transformTreeToRespok(stageRoot);
    const stagePluginDir = join(stageRoot, slug);
    if (!existsSync(join(stagePluginDir, `${slug}.php`))) throw new Error(`staged plugin has no ${slug}/${slug}.php`);
    const publicKey = readPublicKey(join(stagePluginDir, 'src', 'Support', 'Updater.php'));

    // -X: no extra file attributes; -D: no directory entries; a sorted
    // explicit list and one fixed date per version: same source, same bytes.
    // Run from stageRoot so every entry starts with "<slug>/" — required for
    // WordPress's Plugins → Add New → Upload Plugin. zip writes local time,
    // so TZ=UTC makes a Mac build byte-identical to CI's.
    const time = fixedTimeFor(version);
    const files = listFiles(stagePluginDir).map((f) => relative(stageRoot, f));
    for (const f of files) utimesSync(join(stageRoot, f), time, time);
    const built = join(work, `${slug}.zip`);
    execFileSync('zip', ['-X', '-q', '-D', built, ...files], { cwd: stageRoot, stdio: 'inherit', env: { ...process.env, TZ: 'UTC' } });
    if (!existsSync(built)) {
      throw new Error(`zip reported success but ${built} was not created`);
    }
    const fresh = sha256File(built);

    const signed = signedManifest(manifestFile, publicKey);
    const waits = !!signed && isLaterVersion(version, signed.version);
    const frozen = (signed?.version === version || waits)
      && sha256File(outFile) === signed.sha256
      && !process.env.WEBYAR_WOOCOMMERCE_REBUILD;
    if (frozen) {
      // The signed release is what stores verify and install: keep it byte for byte.
      if (waits) {
        log.warn(`[woocommerce] ${slug} ${version} waits for its release: the site keeps serving the signed ${signed.version}. To release it, build with WEBYAR_WOOCOMMERCE_REBUILD=1 and sign the new manifest.`);
      } else if (fresh !== signed.sha256) {
        log.warn(`[woocommerce] ${slug} ${version} is signed and frozen; the source now builds a different zip — bump the plugin Version and sign the new manifest to release it.`);
      }
      log.log(`✅ WordPress plugin: kept signed ${slug} v${signed.version} (${signed.sha256.slice(0, 12)}…)`);
      return { slug, version: signed.version, zip: outFile, manifest: manifestFile, kept: true };
    }

    mkdirSync(outDir, { recursive: true });
    cpSync(built, outFile);
    const body = manifestBody(stagePluginDir, slug, manifestFile, version, fresh, readFileSync(outFile).length);
    writeFileSync(manifestFile, body, 'utf8');
    if (!existsSync(sigFile) || !verifyManifest(Buffer.from(body), readFileSync(sigFile, 'utf8'), publicKey)) {
      // A stale signature would make stores report "signature invalid"
      // instead of the truth: this version is not signed yet.
      rmSync(sigFile, { force: true });
      log.warn(`[woocommerce] ${slug}.json is not signed for v${version}: stores will not be offered this update until the manifest is signed on the release host (see scripts/plugin-release-signature.mjs).`);
    }
    log.log(`✅ WordPress plugin packaged: ${outFile.replace(ROOT + '/', '')} (v${version}, ${fresh.slice(0, 12)}…)`);
    return { slug, version, zip: outFile, manifest: manifestFile, kept: false };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  for (const edition of pluginEditionsFor(resolveBuildBrand(process.env))) packageWooCommerce({ edition });
}
