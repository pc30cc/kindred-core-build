// Builds src/Webyar.Core/Localization/strings.json from the strings the other
// clients already use, so the native app can never word something differently:
//   - windows/src/renderer/src/i18n/strings.json  (generated from the iOS app)
//   - windows/src/renderer/src/i18n/extra.ts      (desktop-only lines)
//   - windows-native/scripts/native-strings.json  (lines only the native app has)
// Later sources win over earlier ones with the same key. Never word a line in
// the generated file alone: it belongs in one of the sources above. A line of
// the file that none of them has stops the script before it writes anything;
// a line that is no longer needed is deleted from both. Run with:
//   node windows-native/scripts/export-strings.mjs [file to write]
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const i18n = join(repo, 'windows', 'src', 'renderer', 'src', 'i18n')
const require = createRequire(join(repo, 'windows', 'package.json'))
const { transformSync } = require('esbuild')

const ios = JSON.parse(readFileSync(join(i18n, 'strings.json'), 'utf8'))
const { code } = transformSync(readFileSync(join(i18n, 'extra.ts'), 'utf8'), { loader: 'ts', format: 'cjs' })
const mod = { exports: {} }
new Function('module', 'exports', code)(mod, mod.exports)
const extra = mod.exports.extra

const native = JSON.parse(readFileSync(join(here, 'native-strings.json'), 'utf8'))
const out = {}
for (const lang of ['en', 'fa', 'tr']) {
  out[lang] = { ...ios[lang], ...extra[lang], ...native[lang] }
}
const every = new Set(Object.values(out).flatMap((lines) => Object.keys(lines)))
const missing = [...every].filter((k) => !out.en[k] || !out.fa[k] || !out.tr[k])
if (missing.length) {
  console.error('Missing translations:', missing.join(', '))
  process.exit(1)
}
const target = process.argv[2] ?? join(here, '..', 'src', 'Webyar.Core', 'Localization', 'strings.json')
const current = existsSync(target) ? JSON.parse(readFileSync(target, 'utf8')) : {}
const lost = Object.entries(current).flatMap(([lang, lines]) =>
  Object.keys(lines).filter((k) => !(k in (out[lang] ?? {}))).map((k) => `${lang}.${k}`))
if (lost.length) {
  console.error('Not in any source (add them to native-strings.json):', lost.join(', '))
  process.exit(1)
}
// The lines keep their place in the file and new ones follow, so a diff shows only what changed.
for (const lang of Object.keys(out)) {
  const placed = Object.keys(current[lang] ?? {}).map((k) => [k, out[lang][k]])
  out[lang] = { ...Object.fromEntries(placed), ...out[lang] }
}
mkdirSync(dirname(target), { recursive: true })
// Direction marks stay visible in the file, as escapes.
const text = JSON.stringify(out, null, 1).replace(/[\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`)
writeFileSync(target, text + '\n')
console.log(`Wrote ${Object.keys(out.en).length} keys × 3 languages to ${target}`)
