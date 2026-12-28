/**
 * What LiveKit tells of a room (routes/livekitWebhook.ts), for the screen
 * shown in its call (screenShare.ts; docs/visitor-widget/P7.md §6.3): who
 * joined or left, a screen published or gone, a recording that runs.
 *
 * An event may come late or twice. Each goes by the connection it names and by
 * who is in the room at this moment, so none of them ends a newer share, and
 * while nobody shows the room is not asked at all. A room that cannot be asked
 * leaves the share as it is: whoever asks next finds out (screenShare.ts).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { mustDb } from '../../utils/mustDb.js';
import { canViewShare, readScreenShare, type StoredScreenShare } from '../../../shared/callScreenShare.js';
import { isScreenSource } from './livekitTwirp.js';
import { isRecordingRunning } from './recordingStart.js';
import { isHolder, peopleInCall, readShareCall, releaseScreenShare, takeShareRight, warnOfShare } from './screenShare.js';

/** The part of a webhook event read here. Any of it may be missing: a track's event names its participant by `sid` and `identity` only. */
export interface ShareRoomEvent {
  event: string;
  participant?: { sid?: string; identity?: string; permission?: { canPublishSources?: Array<string | number> } };
  track?: { source?: string | number };
}

export async function shareAfterRoomEvent(config: ServerConfig, callId: string, ev: ShareRoomEvent): Promise<void> {
  try {
    await follow(config, callId, ev);
  } catch (err) {
    // A track's event does nothing else: LiveKit brings it again. What the
    // others mean for the call goes on without the share.
    if (ev.event.startsWith('track_')) throw err;
    warnOfShare(`${ev.event} changed nothing of a share`, callId, err);
  }
}

async function follow(config: ServerConfig, callId: string, ev: ShareRoomEvent): Promise<void> {
  const call = await readShareCall(config, callId);
  if (!call) return;
  const who = { identity: ev.participant?.identity ?? '', sid: ev.participant?.sid ?? '' };
  const share = readScreenShare(call.screen_share);
  /** The holder, on the connection they show from. */
  const holder = !!share && isHolder(share, who);
  /** The holder's name on another connection: they came back, or this event is of an earlier one. */
  const elsewhere = !!share && !holder && share.identity === who.identity;
  const people = async () => (await peopleInCall(config, call)) ?? [];

  switch (ev.event) {
    case 'participant_joined': {
      const inRoom = share ? await people() : [];
      if (share && inRoom.length) {
        // Its holder is not on that connection any more, and another one never claimed it.
        if (!inRoom.some((one) => isHolder(share, one))) await releaseScreenShare(config, call, 'left');
        // An app that draws every picture as the other person's camera.
        else if (inRoom.some((one) => !isHolder(share, one) && !canViewShare(one.attributes))) await releaseScreenShare(config, call, 'viewer');
      }
      // LiveKit renews a page's token with the rights of the moment, so a page
      // that dropped while it showed comes back with the right and no claim.
      const brought = (ev.participant?.permission?.canPublishSources ?? []).some(isScreenSource);
      if (brought && !holder && !elsewhere) await takeShareRight(config, call, who.identity);
      return;
    }
    case 'participant_left': {
      if (!share) return;
      if (!holder) {
        const inRoom = await peopleInCall(config, call);
        // Somebody can still see it.
        if (!inRoom || (inRoom.some((one) => isHolder(share, one)) && inRoom.length > 1)) return;
      }
      await releaseScreenShare(config, call, 'left');
      return;
    }
    case 'track_published': {
      if (!isScreenSource(ev.track?.source)) return;
      if (holder) {
        if (share.state === 'granted' && (await people()).some((one) => isHolder(share, one) && one.showsScreen)) await markLive(config, callId, share);
      } else if (elsewhere) {
        const inRoom = await people();
        if (inRoom.length && !inRoom.some((one) => isHolder(share, one))) await releaseScreenShare(config, call, 'left');
      } else {
        // Nobody let them, whatever kind of call it is: a token from before
        // tokens were limited to a camera and a microphone.
        await takeShareRight(config, call, who.identity);
      }
      return;
    }
    case 'track_unpublished': {
      if (!isScreenSource(ev.track?.source) || !holder || share.state !== 'live') return;
      const inRoom = await peopleInCall(config, call);
      if (inRoom && !inRoom.some((one) => isHolder(share, one) && one.showsScreen)) await releaseScreenShare(config, call, 'source_ended');
      return;
    }
    case 'egress_started': {
      // One that came late, of a recording that is over, records nothing of this share.
      if (isRecordingRunning(call.recording_state)) await releaseScreenShare(config, call, 'recording');
      return;
    }
  }
}

async function markLive(config: ServerConfig, callId: string, share: StoredScreenShare): Promise<void> {
  await mustDb(
    await getServiceClient(config).from('call_sessions')
      .update({ screen_share: { ...share, state: 'live' } })
      .eq('id', callId).eq('screen_share->>id', share.id),
    'call_sessions.update:shareLive',
  );
}
