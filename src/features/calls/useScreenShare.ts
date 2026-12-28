/**
 * The screen shown in a call, for both of the panel's consoles: the chat's
 * calls (OperatorCallContext) and the call center's (OperatorMediaConsole).
 * It lives where the room lives, so a call made small, or moved to another
 * page, keeps it. The rules are screenShareSession's.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Room } from 'livekit-client';
import { callsApi } from '@/lib/calls-api';
import type { ScreenShareView } from '../../../shared/callScreenShare';
import {
  createScreenShareSession, SCREEN_SHARE_OFF, type ScreenShareApi, type ScreenShareSession, type ScreenShareState,
} from './screenShareSession';

export interface ScreenShare extends ScreenShareState {
  /** Shows this side's own screen. Inside the click, nothing before it. */
  start(): void;
  stop(): void;
  /** Ends the visitor's. */
  end(): void;
  /** Asks the visitor for theirs: a question, which starts nothing. */
  ask(): void;
}

/** A call's own share routes, the same for both kinds of call. */
export function screenShareApi(callId: string): ScreenShareApi {
  return {
    read: async () => (await callsApi.screenShare(callId)).screen_share,
    claim: async (sid) => (await callsApi.claimScreenShare(callId, sid)).screen_share,
    stop: async (sid, reason) => (await callsApi.stopScreenShare(callId, sid, reason)).screen_share,
  };
}

const unheard = () => () => {};
const off = () => SCREEN_SHARE_OFF;

export function useScreenShare(input: {
  room: Room | null;
  /** `screen_share` of the answer that brought the token. Null: this call shares nothing, and the room is left alone. */
  view: ScreenShareView | null;
  api: ScreenShareApi | null;
  /** The console knows of a recording before the room says it. */
  recording?: boolean;
}): ScreenShare {
  const { room, view, api, recording = false } = input;
  const [session, setSession] = useState<ScreenShareSession | null>(null);
  // Read once for each room: what is known later, the session asks for itself.
  const given = useRef({ view, api, recording });
  given.current = { view, api, recording };
  const shares = view !== null && api !== null;
  useEffect(() => {
    const now = given.current;
    if (!room || !shares || !now.view || !now.api) return;
    const made = createScreenShareSession({ room, view: now.view, api: now.api, recording: now.recording });
    setSession(made);
    return () => { made.destroy(); setSession(null); };
  }, [room, shares]);
  useEffect(() => { session?.setRecording(recording); }, [session, recording]);

  const state = useSyncExternalStore(session?.subscribe ?? unheard, session?.state ?? off);
  // The same functions for the whole call: a hang-up stops the share with them.
  const act = useMemo(() => ({
    start: () => session?.start(),
    stop: () => session?.stop(),
    end: () => session?.end(),
    ask: () => session?.ask(),
  }), [session]);
  return useMemo(() => ({ ...state, ...act }), [state, act]);
}
