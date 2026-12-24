/**
 * When a request fails, an English interface shows the server's own wording.
 * Several routes answer with a code (`seat_locked`, `email_provider_error`)
 * in the same field: that is not wording, and every app says what the status
 * means instead, as it does in the other languages.
 *
 * The apps cannot share the rule, so each carries it. What each then shows is
 * tested in its own suite (APIErrorTextTests.swift, ApiErrorTextTest.kt,
 * CoreTests.swift, InboxTests.cs).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const APPS = {
  iOS: 'ios/Webyar/Sources/Localization/APIErrorText.swift',
  Android: 'android/app/src/main/kotlin/com/platform/app/i18n/ApiErrorText.kt',
  macOS: 'macos/Webyar/Core/Inbox/Display.swift',
  Windows: 'windows-native/src/Webyar.Core/Inbox/Display.cs',
  'Windows (Electron)': 'windows/src/renderer/src/lib/format.ts',
};
const CODES = [
  'seat_locked', 'membership_suspended', 'inbox_not_allowed', 'forbidden',
  'email_provider_error', 'email_rate_limited', 'module.disabled',
];
const SENTENCES = ['Not a workspace member', 'workspace_id is required', 'Internal error', 'Invalid email or password'];

describe('a code from the server is never shown as a sentence', () => {
  it.each(Object.entries(APPS))('%s', (_app, path) => {
    const pattern = /\^\[a-z\]\S*\$(?=["/])/.exec(readFileSync(path, 'utf8'))?.[0];
    expect(pattern, `${path} shows whatever the server sent`).toBeDefined();
    const code = new RegExp(pattern!);
    expect(CODES.filter((text) => !code.test(text))).toEqual([]);
    expect(SENTENCES.filter((text) => code.test(text))).toEqual([]);
  });
});
