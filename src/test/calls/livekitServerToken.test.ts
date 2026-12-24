/**
 * What the server's own LiveKit token may do: every method of LiveKit's
 * Egress service (start, stop, list) asks for `video.roomRecord`; the room
 * service asks for the room grants only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { twirp } from '../../../server/services/calls/livekitTwirp';

const SECRET = 'test-livekit-api-secret';

/** The `video` grant of the token a server call of this service is sent with. */
async function grantOf(service: 'livekit.RoomService' | 'livekit.Egress', method: string, room?: string) {
  const fetched = vi.fn(async (_url: string, _init: { headers: Record<string, string> }) => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetched);
  await twirp({ baseUrl: 'wss://livekit.example', apiKey: 'key', apiSecret: SECRET, service, method, body: {}, room });
  const token = fetched.mock.calls[0][1].headers.Authorization.replace('Bearer ', '');
  return (jwt.verify(token, SECRET) as { video: Record<string, unknown> }).video;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('the server\'s token for LiveKit', () => {
  it.each(['StartRoomCompositeEgress', 'StopEgress', 'ListEgress'])('%s may record', async (method) => {
    expect(await grantOf('livekit.Egress', method)).toMatchObject({ roomRecord: true });
  });

  it('the room service keeps its own grants, for the room it names', async () => {
    expect(await grantOf('livekit.RoomService', 'DeleteRoom', 'gs_room')).toEqual({
      roomCreate: true, roomList: true, roomAdmin: true, room: 'gs_room',
    });
  });
});
