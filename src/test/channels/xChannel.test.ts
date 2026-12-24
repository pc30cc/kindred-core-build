// @vitest-environment node
/**
 * X (Twitter) DM channel, piece by piece: OAuth 1.0a request signing, the two
 * kinds of credential, the files a message comes with, and the DM-event →
 * Bot-API translator. The connection as a whole: xConnection.test.ts.
 */
import { createHmac } from 'node:crypto';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { buildOAuth1Header, downloadFile, percentEncode, pollDmEvents } from '../../../channels/providers/x/client.js';
import { parseXCredential, redactXToken, serializeXCredential, type XOAuth1Credential } from '../../../shared/channels/xCredential.js';
import { xDmEventsToBotUpdates } from '../../../server/services/channels/x/toBotUpdate.js';
import type { XDmEvent } from '../../../shared/channels/xDmEvent.js';

// A test asks no name server.
vi.mock('node:dns/promises', async (importOriginal) => {
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  return { ...(await importOriginal<object>()), lookup, default: { lookup } };
});

const CRED: XOAuth1Credential = {
  kind: 'oauth1',
  apiKey: 'consumer-key',
  apiSecret: 'consumer-secret',
  accessToken: 'user-token',
  accessTokenSecret: 'user-token-secret',
};

/** Parses `OAuth k1="v1", k2="v2"` back into a plain object for re-derivation. */
function parseHeader(header: string): Record<string, string> {
  const body = header.replace(/^OAuth\s+/, '');
  const params: Record<string, string> = {};
  for (const pair of body.split(', ')) {
    const eq = pair.indexOf('=');
    const key = decodeURIComponent(pair.slice(0, eq));
    const value = decodeURIComponent(pair.slice(eq + 1).replace(/^"|"$/g, ''));
    params[key] = value;
  }
  return params;
}

describe('X OAuth 1.0a signing', () => {
  it('percent-encodes reserved characters per RFC 3986, unlike encodeURIComponent', () => {
    expect(percentEncode("a b!c*d'e(f)g")).toBe('a%20b%21c%2Ad%27e%28f%29g');
    expect(encodeURIComponent("!*'()")).toBe("!*'()"); // the gap this function closes
  });

  it('produces a header whose signature independently re-derives to the same value', () => {
    const url = 'https://api.x.com/2/dm_conversations/123/messages';
    const header = buildOAuth1Header(CRED, 'POST', url, { foo: 'bar baz' });
    const params = parseHeader(header);

    expect(params.oauth_consumer_key).toBe(CRED.apiKey);
    expect(params.oauth_token).toBe(CRED.accessToken);
    expect(params.oauth_signature_method).toBe('HMAC-SHA1');
    expect(params.oauth_version).toBe('1.0');

    // Re-derive the signature from the header's own nonce/timestamp plus the
    // known query params, exactly as the OAuth 1.0a spec defines it.
    const allParams: Record<string, string> = {
      oauth_consumer_key: params.oauth_consumer_key,
      oauth_nonce: params.oauth_nonce,
      oauth_signature_method: params.oauth_signature_method,
      oauth_timestamp: params.oauth_timestamp,
      oauth_token: params.oauth_token,
      oauth_version: params.oauth_version,
      foo: 'bar baz',
    };
    const paramString = Object.keys(allParams)
      .sort()
      .map((key) => `${percentEncode(key)}=${percentEncode(allParams[key])}`)
      .join('&');
    const baseString = `POST&${percentEncode(url)}&${percentEncode(paramString)}`;
    const signingKey = `${percentEncode(CRED.apiSecret)}&${percentEncode(CRED.accessTokenSecret)}`;
    const expectedSignature = createHmac('sha1', signingKey).update(baseString).digest('base64');

    expect(params.oauth_signature).toBe(expectedSignature);
  });

  it('a different consumer secret produces a different signature', () => {
    const url = 'https://api.x.com/2/users/me';
    const a = parseHeader(buildOAuth1Header(CRED, 'GET', url)).oauth_signature;
    const b = parseHeader(buildOAuth1Header({ ...CRED, apiSecret: 'different' }, 'GET', url))
      .oauth_signature;
    expect(a).not.toBe(b);
  });

  it('query params change the signature (they are part of the signature base)', () => {
    const url = 'https://api.x.com/2/dm_events';
    const a = parseHeader(buildOAuth1Header(CRED, 'GET', url, { max_results: '50' })).oauth_signature;
    const b = parseHeader(buildOAuth1Header(CRED, 'GET', url, { max_results: '10' })).oauth_signature;
    expect(a).not.toBe(b);
  });
});

describe('X credential parsing', () => {
  it('reads both kinds: the tokens of a sign-in, and the four keys of an older connection', () => {
    const signedIn = { kind: 'oauth2' as const, clientId: 'c', clientSecret: 's', accessToken: 'a', refreshToken: 'r', expiresAt: 5 };
    expect(parseXCredential(serializeXCredential(signedIn))).toEqual(signedIn);
    const cred = parseXCredential(JSON.stringify({
      api_key: 'k', api_secret: 's', access_token: 't', access_token_secret: 'ts',
    }));
    expect(cred).toEqual({ kind: 'oauth1', apiKey: 'k', apiSecret: 's', accessToken: 't', accessTokenSecret: 'ts' });
  });

  it('rejects an envelope with a part missing', () => {
    expect(() => parseXCredential(JSON.stringify({ api_key: 'k', api_secret: 's', access_token: 't' })))
      .toThrow(/missing/);
  });

  it('rejects a non-JSON credential', () => {
    expect(() => parseXCredential('not-json')).toThrow(/JSON envelope/);
  });

  it('takes a token out of what is logged', () => {
    const text = `token=${'a'.repeat(40)}-${'b'.repeat(30)} rest`;
    expect(redactXToken(text)).toBe('token=[REDACTED_ACCESS_TOKEN] rest');
  });
});

describe('X files', () => {
  const signedIn = serializeXCredential({ kind: 'oauth2', clientId: 'c', clientSecret: 's', accessToken: 'the-token', refreshToken: 'r', expiresAt: 5 });
  const requests: Array<{ url: string; authorization: string | null }> = [];
  const answerWith = (body: string) =>
    vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
      requests.push({ url: String(input), authorization: new Headers(init.headers).get('authorization') });
      return new Response(body);
    });
  afterEach(() => {
    requests.length = 0;
    vi.unstubAllGlobals();
  });

  it('a video is the file of a size we can keep, not its still picture', async () => {
    const variant = (bit_rate: number) => ({ bit_rate, content_type: 'video/mp4', url: `https://video.twimg.com/${bit_rate}.mp4` });
    answerWith(JSON.stringify({
      data: [{ id: '10', event_type: 'MessageCreate', sender_id: '7', dm_conversation_id: '1-7', attachments: { media_keys: ['7_1', '3_2'] } }],
      includes: { media: [
        { media_key: '7_1', type: 'video', preview_image_url: 'https://pbs.twimg.com/still.jpg', variants: [{ content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/l.m3u8' }, variant(2_176_000), variant(832_000), variant(256_000)] },
        { media_key: '3_2', type: 'photo', url: 'https://pbs.twimg.com/photo.jpg' },
      ] },
    }));
    const [event] = await pollDmEvents(signedIn, null);
    expect(event.mediaUrls).toEqual([
      { kind: 'video', url: 'https://video.twimg.com/832000.mp4' },
      { kind: 'photo', url: 'https://pbs.twimg.com/photo.jpg' },
    ]);
  });

  it('a picture only the two people may see is read through the API, and the token goes nowhere else', async () => {
    answerWith('bytes');
    await downloadFile(signedIn, 'https://ton.twitter.com/1.1/ton/data/dm/11/22/picture.jpg', 100);
    await downloadFile(signedIn, 'https://pbs.twimg.com/photo.jpg', 100);
    expect(requests).toEqual([
      { url: 'https://api.x.com/2/dm_conversations/media/11/22/picture.jpg', authorization: 'Bearer the-token' },
      { url: 'https://pbs.twimg.com/photo.jpg', authorization: null },
    ]);
  });
});

describe('X DM events → Bot-API updates', () => {
  const baseEvent: XDmEvent = {
    id: '1900000000000000001',
    text: 'Hello there',
    eventType: 'MessageCreate',
    createdAt: '2026-09-10T12:00:00.000Z',
    dmConversationId: 'dm-conv-1',
    senderId: 'user-42',
    senderUsername: 'someone',
    mediaUrls: [],
  };

  it('translates a text DM into a Bot-API message keyed by the conversation id', () => {
    const [update] = xDmEventsToBotUpdates([baseEvent], 'self-1');
    expect(update.message.chat).toMatchObject({ id: 'dm-conv-1' });
    expect(update.message.from).toMatchObject({ id: 'user-42' });
    expect(update.message.text).toBe('Hello there');
  });

  it('drops the connected account\'s own outbound echoes', () => {
    const updates = xDmEventsToBotUpdates([{ ...baseEvent, senderId: 'self-1' }], 'self-1');
    expect(updates).toEqual([]);
  });

  it('drops events with neither text nor a resolvable attachment', () => {
    const updates = xDmEventsToBotUpdates([{ ...baseEvent, text: null }], 'self-1');
    expect(updates).toEqual([]);
  });

  it('maps a photo attachment into the shared photo shape', () => {
    const event: XDmEvent = { ...baseEvent, text: null, mediaUrls: [{ kind: 'photo', url: 'https://pbs.twimg.com/x.jpg' }] };
    const [update] = xDmEventsToBotUpdates([event], 'self-1');
    expect(update.message.photo[0].file_id).toBe('https://pbs.twimg.com/x.jpg');
  });

  it('produces a stable numeric message id for the same event id', () => {
    const [a] = xDmEventsToBotUpdates([baseEvent], 'self-1');
    const [b] = xDmEventsToBotUpdates([baseEvent], 'self-1');
    expect(a.message.message_id).toBe(b.message.message_id);
    expect(typeof a.message.message_id).toBe('number');
  });
});
