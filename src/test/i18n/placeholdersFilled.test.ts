/**
 * A text's values are written {{name}}: t() fills only those. So
 *   - a literal key called with values has each of them as {{name}} in
 *     English, Persian and Turkish, or it would show the braces as they are;
 *   - a text with {name} or {{name}} is not shown without that value: the
 *     caller passes it, or fills it itself (`t(key).replace('{name}', …)`).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { brandTokens } from '@/lib/brand';

type Tree = { [key: string]: string | Tree };
const LOCALES: Record<string, Tree> = { en: en as unknown as Tree, fa: fa as unknown as Tree, tr: tr as unknown as Tree };

function text(locale: string, key: string): string | null {
  let node: string | Tree | undefined = LOCALES[locale];
  for (const part of key.split('.')) node = typeof node === 'object' ? node[part] : undefined;
  return typeof node === 'string' ? node : null;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== 'test' && name !== '__tests__' && name !== 'locales') sourceFiles(path, out);
    } else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}

interface Call { where: string; key: string; hasParams: boolean; params: string[]; filled: string[] }

/** Every t('literal.key', {…}) with the names it passes and what is filled around it. */
function calls(): Call[] {
  const found: Call[] = [];
  for (const file of sourceFiles(join(process.cwd(), 'src'))) {
    const code = readFileSync(file, 'utf8');
    if (!/\bt\(/.test(code)) continue;
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't') {
        const [first, second] = node.arguments;
        const keys = first ? literals(first) : [];
        const params = second && ts.isObjectLiteralExpression(second)
          ? second.properties.flatMap((p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? [p.name.text] : []))
          : [];
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        for (const key of keys) {
          found.push({ where: `${relative(process.cwd(), file)}:${line}`, key, hasParams: !!second, params, filled: filledAround(node) });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

/** 'a.b', or both sides of `x ? 'a.b' : 'a.c'`. */
function literals(node: ts.Expression): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node)) return [...literals(node.whenTrue), ...literals(node.whenFalse)];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return literals(node.expression);
  return [];
}

/** What is filled outside t(), braces included: `t(…).replace('{name}', …)`, or {{name}} of `withSlot(t(…), 'name', <x/>)`. */
function filledAround(call: ts.Node): string[] {
  const tokens: string[] = [];
  if (ts.isCallExpression(call.parent) && ts.isIdentifier(call.parent.expression) && call.parent.expression.text === 'withSlot') {
    const slot = call.parent.arguments[1];
    if (slot && ts.isStringLiteralLike(slot)) tokens.push(`{{${slot.text}}}`);
  }
  let node: ts.Node = call;
  // String(t('…')).replace(…), (t('…') || '…').replace(…)
  if (ts.isCallExpression(node.parent) && ts.isIdentifier(node.parent.expression) && node.parent.expression.text === 'String') node = node.parent;
  while (ts.isParenthesizedExpression(node.parent) || ts.isBinaryExpression(node.parent) || ts.isAsExpression(node.parent)) node = node.parent;
  while (ts.isPropertyAccessExpression(node.parent) && ts.isCallExpression(node.parent.parent)) {
    const chained = node.parent.parent;
    const arg = chained.arguments[0];
    if (arg && ts.isStringLiteralLike(arg)) tokens.push(arg.text);
    node = chained;
  }
  return tokens;
}

/** Filled by t() itself in every text. */
const BRAND = new Set(Object.keys(brandTokens('en')));

const singles = (value: string) => [...value.matchAll(/(?<!\{)\{(\w+)\}(?!\})/g)].map((m) => m[1]);
const doubles = (value: string) => [...value.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);

describe('values in translated texts', () => {
  const all = calls();

  it('reads the calls of the panel', () => {
    expect(all.length).toBeGreaterThan(2000);
  });

  it('a value passed to t() is never left as {name} in the text', () => {
    const wrong: string[] = [];
    for (const { where, key, params } of all) {
      for (const locale of Object.keys(LOCALES)) {
        const value = text(locale, key);
        if (!value) continue;
        for (const name of singles(value)) if (params.includes(name)) wrong.push(`${where} ${locale} ${key}: {${name}}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('a text with values is never shown without them', () => {
    // These show the braces on purpose: they tell the admin what to write.
    const aboutBraces = new Set(['admin.notifications.templates.variables', 'admin.mapGeo.tiles.urlTemplateHint', 'admin.mapGeo.tiles.unknownPlaceholder']);
    const wrong: string[] = [];
    for (const { where, key, hasParams, params, filled } of all) {
      if (aboutBraces.has(key)) continue;
      for (const locale of Object.keys(LOCALES)) {
        const value = text(locale, key);
        if (!value) continue;
        for (const name of singles(value)) if (!filled.includes(`{${name}}`) && !params.includes(name)) wrong.push(`${where} ${locale} ${key}: {${name}}`);
        if (hasParams) continue;
        for (const name of doubles(value)) if (!filled.includes(`{{${name}}}`) && !BRAND.has(name)) wrong.push(`${where} ${locale} ${key}: {{${name}}}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
