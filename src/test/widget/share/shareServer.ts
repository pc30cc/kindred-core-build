/**
 * The server's side of a shown screen, for the tests of the module and of the
 * call widget that carries it: the call's own share route, answered with
 * shared/callScreenShare.ts as server/services/calls/screenShare.ts answers
 * it, and the right it gives and takes back in the room.
 */
import type { FakeRoom } from '../../callWidget/mountCallWidget';
import { screenShareRefusal, screenShareView, type ScreenShareView, type StoredScreenShare } from '../../../../shared/callScreenShare';

type Dict = Record<string, unknown>;

/** An answer of the share route; status 0: none came. */
export interface ShareAnswer { status: number; body?: unknown }

export interface ShareServer {
  /** The call is in progress, recorded, shown by somebody. */
  live: boolean;
  recording: boolean;
  share: Pick<StoredScreenShare, 'side' | 'identity' | 'sid'> | null;
  /** What the visitor is told. */
  view(): ScreenShareView;
  /** `GET`, `POST` or `POST /stop`. */
  answer(what: string, body: Dict | undefined): ShareAnswer;
}

/** What the media server does a moment after the answer. */
const soon = async (run: () => void) => { for (let i = 0; i < 20; i++) await Promise.resolve(); run(); };

export function shareServer(o: {
  /** The call's room, once there is one. */
  room: () => FakeRoom | null;
  /** What a GET answers beside the share: the call widget's words. */
  says?: () => Dict;
  /** When the right comes: with the room's own message before the claim's answer, after it (default), or never. */
  right?: 'before' | 'after' | 'never';
}): ShareServer {
  const { right = 'after' } = o;
  const s: ShareServer = {
    live: true, recording: false, share: null,
    view: () => screenShareView({
      live: s.live, recording: s.recording, share: s.share, me: 'visitor',
      others: o.room() ? [...o.room()!.remoteParticipants.values()].map((p) => ({ attributes: p.attributes ?? {} })) : undefined,
    }),
    answer(what, body) {
      if (what === 'POST') {
        const { blocked } = s.view();
        if (blocked) return screenShareRefusal(blocked);
        s.share = { side: 'visitor', identity: 'visitor', sid: String(body!.sid) };
        if (right === 'before') o.room()!.permit(true);
        if (right === 'after') void soon(() => { if (s.share) o.room()!.permit(true); });
      }
      if (what === 'POST /stop' && s.share?.sid === body!.sid) {
        s.share = null;
        void soon(() => { o.room()?.permit(false); });
      }
      return { status: 200, body: { screen_share: s.view(), ...(what === 'GET' ? o.says?.() : {}) } };
    },
  };
  return s;
}
