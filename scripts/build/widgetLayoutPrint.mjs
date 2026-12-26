/**
 * The print of the widgets' layout: a hash of the stylesheets and templates
 * that decide whether a word fits. The layout matrix records it beside what it
 * measured (shared/visitorLanguageReview.json `fit.print`), and the panel's
 * build carries its own (vite.config.ts `__WIDGET_LAYOUT_PRINT__`), so Super
 * Admin says "not measured for this version" once one of these files changed.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PLACES = ['public/widget', 'public/call-widget'];
const LAYOUT_FILE = /^(?:presentation-.+\.(?:css|js)|runtime.*\.css)$/;
/** A build's hashed copy (`presentation-t1.0123abcd.css`): the source beside it counts. */
const HASHED = /\.[0-9a-f]{8,}\.(?:css|js)$/;

/** Twelve hex digits, '' for a tree without the widgets' sources. */
export function widgetLayoutPrint(root = ROOT) {
  const hash = createHash('sha256');
  let files = 0;
  for (const place of PLACES) {
    const dir = join(root, place);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).filter((f) => LAYOUT_FILE.test(f) && !HASHED.test(f)).sort()) {
      hash.update(`${place}/${name}\0`).update(readFileSync(join(dir, name))).update('\0');
      files++;
    }
  }
  return files ? hash.digest('hex').slice(0, 12) : '';
}
