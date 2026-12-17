import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Linter } from 'eslint';
import globals from 'globals';

/**
 * No widget script names a function or variable that its scope cannot see.
 *
 * The widgets are plain scripts. Nothing builds or type-checks them, and their
 * handlers wrap most work in `try { … } catch (_) {}`. So a call to a name
 * that lives in another closure throws a ReferenceError, the catch swallows
 * it, and nothing tells anyone. The visitor's hang-up did exactly that:
 * closeCallSurface (in __gs_runtime.init) called postCallInvitationAction,
 * which lives in createChatUI. The invitation's /end never went out, so the
 * server only heard about it from the operator console's fallback, and
 * logged the end as the system's instead of the visitor's.
 *
 * ESLint's no-undef, run with the browser's globals, finds every such name.
 */
const DIRS = ['public/widget', 'public/call-widget'];

/** Globals a build step puts in (scripts/call-widget-hash.js replaces it in l.js). */
const BUILD_GLOBALS: Record<string, Record<string, 'readonly'>> = {
  'public/call-widget/l.js': { __CALL_WIDGET_BUILD__: 'readonly' },
};

/**
 * Known and reported, not yet fixed. Each entry is `file: name`.
 *
 * runtime.js, createTransport's onConversationDenied: `chatStore.set({
 * conversationId: null })` after a /poll 403. chatStore is not in
 * createTransport's scope, so the line has never run. runtime-chat.js's catch
 * swallows the error, and only the transport's own id is dropped. Making it
 * run changes which conversation the widget shows after a denied poll, so it
 * waits for its own reviewed change. Remove it from this list when fixed.
 */
const KNOWN: string[] = ['public/widget/runtime.js: chatStore'];

function scripts(): string[] {
  return DIRS.flatMap((dir) => readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => join(dir, f)))
    .sort();
}

function undefinedNames(file: string): string[] {
  const linter = new Linter({ configType: 'flat' });
  const messages = linter.verify(readFileSync(file, 'utf8'), [{
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.browser, ...(BUILD_GLOBALS[file] || {}) },
    },
    rules: { 'no-undef': 'error' },
  }], file);
  const fatal = messages.filter((m) => m.fatal);
  expect(fatal.map((m) => `${file}:${m.line} ${m.message}`), 'every widget script parses').toEqual([]);
  return messages
    .filter((m) => m.ruleId === 'no-undef')
    .map((m) => `${file}: ${/'([^']+)'/.exec(m.message)?.[1] ?? m.message}`);
}

describe('widget scripts: no name their scope cannot see', () => {
  it('covers both widgets', () => {
    const files = scripts();
    expect(files).toContain('public/widget/runtime.js');
    expect(files).toContain('public/widget/loader.js');
    expect(files).toContain('public/call-widget/runtime.js');
    expect(files.length).toBeGreaterThanOrEqual(20);
  });

  it('finds only the names known and reported', () => {
    const found = scripts().flatMap(undefinedNames);
    expect(found.sort()).toEqual([...KNOWN].sort());
  });

  it('reaches the invitation\'s /end from the hang-up through createChatUI', () => {
    const runtime = readFileSync('public/widget/runtime.js', 'utf8');
    expect(runtime).toContain('postCallInvitationAction: postCallInvitationAction,');
    expect(runtime).toContain("chatUI.postCallInvitationAction(snap.invitationId, 'end')");
  });
});
