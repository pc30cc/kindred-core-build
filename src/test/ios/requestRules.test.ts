/**
 * How the iPhone app sends the requests whose rules a build cannot check
 * (there is no Xcode here, so the source is read):
 *
 * - "Send with AI" waits longer than the server may take over it, and carries
 *   the dictation's own id, so a repeat is answered with the message already
 *   delivered;
 * - an e-mail attachment goes up as bytes whatever file it is: the server
 *   parses a body labelled application/json as a request;
 * - a change of password hands on the server's reason: a wrong current password
 *   is a sentence of its own (and the one the app looks for is the server's).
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

  it('uploads an e-mail attachment as plain bytes, its type in the query', () => {
    const upload = method('stageEmailAttachment');
    expect(upload).toContain('setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")');
    expect(upload).toContain('URLQueryItem(name: "content_type", value: contentType)');
    expect(upload).not.toContain('setValue(contentType');
  });

  it('hands on why a new password was refused', () => {
    const change = method('changePassword');
    expect(change).toContain('exchange(request)');
    // `performIgnoringBody` drops the reason.
    expect(change).not.toContain('performIgnoringBody');

    const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
    const sentence = /wrongCurrentPassword = "([^"]+)"/
      .exec(read('ios/Webyar/Sources/Features/Settings/SecurityView.swift'))?.[1];
    expect(sentence).toBeTruthy();
    expect(read('server/routes/account.ts')).toContain(`res.status(400).json({ error: '${sentence}' })`);
  });
});
