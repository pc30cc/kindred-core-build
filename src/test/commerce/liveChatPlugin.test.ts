/**
 * The chat widget for WordPress (plugins/webyar-live-chat), both editions, as
 * packaged by scripts/build-live-chat-plugin-zip.mjs:
 *
 *   - built twice the same, and the same as the committed downloads;
 *   - the RESPOK package carries nothing of the Iran brand, and its own
 *     addresses, which are the ones the widget and its API really have;
 *   - it follows WordPress.org's rules it is meant for (slug = folder = text
 *     domain, no updater of its own);
 *   - every text is translated, in PHP and in the block editor;
 *   - with PHP: every file parses, and the pasted ID and the page addresses
 *     are read as the settings page promises.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { IRAN_BRAND_PATTERNS } from '../../../scripts/build/brandAudit.mjs';
import { readMo } from '../../../scripts/build/pluginEdition.mjs';

const root = join(__dirname, '..', '..', '..');
const has = (bin: string) => { try { execFileSync(bin, ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } };
const HAS_ZIP = has('zip') && has('unzip');
const HAS_PHP = has('php');
const ID = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';

const EDITIONS = [
  { edition: 'iran', slug: 'webyar', ns: 'WebYar\\LiveChat', app: 'https://app.webyar.ai', api: 'https://api.webyar.ai' },
  { edition: 'respok', slug: 'respok', ns: 'Respok\\LiveChat', app: 'https://app.respok.app', api: 'https://api.respok.app' },
] as const;

function walk(dir: string): string[] {
  return readdirSync(dir).sort().flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
}

describe.skipIf(!HAS_ZIP)('the chat widget for WordPress', () => {
  let work = '';
  const zip: Record<string, string> = {};
  const read = (slug: string, file: string) => readFileSync(join(work, 'x', slug, file), 'utf8');

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'live-chat-plugin-'));
    const { packageLiveChat } = await import('../../../scripts/build-live-chat-plugin-zip.mjs');
    for (const { edition, slug } of EDITIONS) {
      zip[slug] = packageLiveChat({ edition, outDir: work, log: { log: () => {} } as Console });
      mkdirSync(join(work, 'x'), { recursive: true });
      execFileSync('unzip', ['-q', zip[slug], '-d', join(work, 'x')]);
    }
  }, 60_000);
  afterAll(() => { if (work) rmSync(work, { recursive: true, force: true }); });

  it.each(EDITIONS)('$slug: the committed download is this source’s package', ({ slug }) => {
    const committed = join(work, `committed-${slug}`);
    execFileSync('unzip', ['-q', join(root, 'public', 'downloads', `${slug}-live-chat.zip`), '-d', committed]);
    const files = walk(committed).map((f) => relative(committed, f));
    expect(files).toEqual(walk(join(work, 'x', slug)).map((f) => relative(join(work, 'x'), f)));
    for (const f of files) expect(readFileSync(join(committed, f)).equals(readFileSync(join(work, 'x', f))), f).toBe(true);
  });

  it.each(EDITIONS)('$slug: built again, the same bytes', async ({ edition, slug }) => {
    const { packageLiveChat } = await import('../../../scripts/build-live-chat-plugin-zip.mjs');
    const again = packageLiveChat({ edition, outDir: join(work, 'again'), log: { log: () => {} } as Console });
    expect(readFileSync(again).equals(readFileSync(zip[slug]))).toBe(true);
  });

  it('each readme names its own WordPress.org account', () => {
    expect(read('webyar', 'readme.txt')).toContain('\nContributors: webyarai\n');
    expect(read('respok', 'readme.txt')).toContain('\nContributors: respok\n');
  });

  it('is named by the brand alone, which makes its WordPress.org address', () => {
    for (const [slug, name] of [['webyar', 'WebYar'], ['respok', 'RESPOK']]) {
      expect(read(slug, `${slug}.php`)).toMatch(new RegExp(`^ \\* Plugin Name:\\s+${name}$`, 'm'));
      expect(read(slug, 'readme.txt').split('\n')[0]).toBe(`=== ${name} ===`);
      // WordPress.org refuses an upload whose two addresses are the same.
      const uri = (field: string) => read(slug, `${slug}.php`).match(new RegExp(`^ \\* ${field} URI:\\s+(https://\\S+)$`, 'm'))?.[1];
      expect(uri('Plugin')).toBeTruthy();
      expect(uri('Plugin')).not.toBe(uri('Author'));
    }
  });

  it('nothing of the Iran brand in the RESPOK package', () => {
    for (const file of walk(join(work, 'x', 'respok'))) {
      const text = `${relative(work, file)}\n${readFileSync(file, 'utf8')}`;
      expect(IRAN_BRAND_PATTERNS.filter((re: RegExp) => re.test(text)), file).toEqual([]);
    }
  });

  it.each(EDITIONS)('$slug: its addresses, its text domain, and no updater', ({ slug, app, api }) => {
    const brand = read(slug, 'src/Brand.php');
    expect(brand).toContain(`'${app}'`);
    expect(brand).toContain(`'${api}'`);
    const main = read(slug, `${slug}.php`);
    expect(main).toMatch(new RegExp(`^ \\* Text Domain:\\s+${slug}$`, 'm'));
    expect(main).not.toMatch(/Update URI/i);
    const php = walk(join(work, 'x', slug)).filter((f) => f.endsWith('.php')).map((f) => readFileSync(f, 'utf8')).join('\n');
    expect(php).not.toMatch(/pre_set_site_transient_update_plugins|site_transient_update_plugins/);
    for (const [, domain] of php.matchAll(/(?:__|_e|_x|esc_html__|esc_html_e|esc_attr__|esc_attr_e)\(\s*'(?:[^'\\]|\\.)*',\s*'([^']+)'/g)) expect(domain).toBe(slug);
  });

  it.each(EDITIONS)('$slug: every text is in Persian and Turkish', ({ slug }) => {
    const source = walk(join(work, 'x', slug)).filter((f) => /src\/.*\.php$/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');
    const texts = [...source.matchAll(/(?:\b__|\b_e|esc_html__|esc_html_e|esc_attr__|esc_attr_e)\(\s*'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'"));
    expect(texts.length).toBeGreaterThan(40);
    for (const locale of ['fa_IR', 'tr_TR']) {
      const known = readMo(readFileSync(join(work, 'x', slug, 'languages', `${slug}-${locale}.mo`)));
      expect(texts.filter((t) => !known.get(t)), locale).toEqual([]);
      const editor = JSON.parse(read(slug, `languages/${slug}-${locale}-${slug}-live-chat-button-editor-script.json`));
      for (const [, text] of read(slug, 'blocks/button/editor.js').matchAll(/__\(\s*'([^']+)'/g)) {
        expect(editor.locale_data.messages[text]?.[0], `${locale}: ${text}`).toBeTruthy();
      }
    }
  });

  it.skipIf(!HAS_PHP)('every PHP file parses', () => {
    for (const { slug } of EDITIONS) {
      for (const file of walk(join(work, 'x', slug)).filter((f) => f.endsWith('.php'))) execFileSync('php', ['-l', file], { stdio: 'pipe' });
    }
  }, 60_000);

  it.skipIf(!HAS_PHP).each(EDITIONS)('$slug: reads a pasted ID or install code, and page addresses', ({ slug, ns }) => {
    const code = `
      define('ABSPATH', '/');
      function wp_check_invalid_utf8($s) { return $s; }
      function absint($n) { return abs((int) $n); }
      function esc_html($s) { return $s; }
      function __($s) { return $s; }
      function home_url($p = '') { return 'https://shop.test/blog' . $p; }
      function wp_parse_url($u, $c = -1) { return parse_url($u, $c); }
      $errors = 0; function add_settings_error() { global $errors; $errors++; }
      require $argv[1] . '/src/Settings.php'; require $argv[1] . '/src/PageRules.php'; require $argv[1] . '/src/Status.php';
      $id = [${ns}\\Settings::class, 'find_workspace_id']; $n = [${ns}\\PageRules::class, 'normalize']; $m = [${ns}\\PageRules::class, 'matches'];
      $clean = fn($s) => ${ns}\\Settings::sanitize($s);
      // Twice, as WordPress does on its first save: the second time the text is what was stored.
      $persian = $clean($clean(['paths' => "/محصولات/\\r\\n/تماس-با-ما/*\\n/%D9%85/"]))['paths'];
      $query = $clean(['paths' => "https://shop.test/?page_id=12\\nhttps://shop.test/blog/?p=3\\n/about/?a=1"])['paths'];
      $own = $clean(['paths' => "shop.test/landing/\\nWWW.shop.test:8080/a\\nshop.test\\nshop.test.evil/x\\nother.test/y"])['paths'];
      $live = ['session_token' => 't'];
      echo json_encode([
        array_map($id, ['${ID}', ' ${ID.toUpperCase()} ', '<script>window.__gs_id="${ID}";</script>', 'nonsense', '']),
        array_map($n, ['https://shop.test/Landing/?a=1', 'about', '/%D8%AF%D8%B1/', '/']),
        [$m('/landing', '/landing/*'), $m('/landing/a/b', '/landing/*'), $m('/landings', '/landing/*'), $m('/a.b', '/a.b'), $m('/axb', '/a.b')],
        explode("\\n", $persian), [$query, $errors], explode("\\n", $own),
        array_map(fn($a) => ${ns}\\Status::read(...$a), [
          [200, $live], [200, $live + ['config' => ['features' => ['chat' => true]]]], [200, $live + ['config' => ['features' => ['chat' => false]]]],
          [200, ['disabled' => true]], [404, ['disabled' => true]], [404, []], [403, ['code' => 'ORIGIN_DENIED']], [403, []], [502, []],
        ]),
      ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);`;
    const result = execFileSync('php', ['-r', code, '--', join(work, 'x', slug)], { encoding: 'utf8' });
    expect(JSON.parse(result)).toEqual([
      [ID, ID, ID, '', ''],
      ['/landing', '/about', '/در', '/'],
      [true, true, false, true, false],
      ['/محصولات', '/تماس-با-ما/*', '/م'],
      ['/about', 2],
      ['/landing', '/a', '/', '/shop.test.evil/x', '/other.test/y'],
      ['ok', 'ok', 'no_chat', 'off', 'not_found', 'unreachable', 'domain', 'unreachable', 'unreachable'],
    ]);
  });
});
