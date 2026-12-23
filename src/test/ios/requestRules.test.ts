/**
 * How the iPhone app sends the requests whose rules a build cannot check
 * (there is no Xcode here, so the source is read):
 *
 * - "Send with AI" waits longer than the server may take over it, and carries
 *   the dictation's own id, so a repeat is answered with the message already
 *   delivered.
 *
 * What the app does with the answers: ios/Webyar/Tests/App/SayNowModelTests.swift.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const client = readFileSync(
  join(process.cwd(), 'ios/Webyar/Sources/Core/Networking/APIClient.swift'),
  'utf8',
).replace(/^\s*\/\/.*$/gm, '');

function method(name: string): string {
  const start = client.indexOf(`func ${name}(`);
  expect(start, `${name} exists`).toBeGreaterThan(-1);
  return client.slice(start, client.indexOf('\n    }\n', start));
}

describe('iPhone app: request rules', () => {
  it('waits 90 s for "Send with AI" and names the dictation', () => {
    const sayNow = method('aiSayNow');
    expect(sayNow).toContain('request.timeoutInterval = 90');
    expect(sayNow).toContain('client_message_id: clientMessageID');
  });
});
