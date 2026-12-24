/**
 * Phase 8A — Jitsi provider stub. Capability flags only, never ready: there
 * is no adapter that opens a Jitsi room or mints its token, and a saved RTC
 * URL is LiveKit's. Reserved for a future phase, as Janus is.
 */
import type { CallProvider } from './types.js';
import { CallProviderNotReadyError } from './types.js';

export const jitsiProvider: CallProvider = {
  id: 'jitsi',
  supportsAudio: () => true,
  supportsVideo: () => true,
  supportsScreenShare: () => true,
  supportsRecording: () => false,

  async isReady() { return false; },
  async createRoom() { throw new CallProviderNotReadyError('jitsi', 'Jitsi adapter not implemented.'); },
  async closeRoom() { /* no-op */ },
  async createParticipantToken() { throw new CallProviderNotReadyError('jitsi', 'Jitsi adapter not implemented.'); },
  async revokeParticipant() { /* no-op */ },
  async startRecording() { throw new CallProviderNotReadyError('jitsi', 'Jitsi adapter not implemented.'); },
  async stopRecording(_c, recordingId) { return { recordingId, status: 'failed' as const }; },
  async getRoomState(_c, providerRoomId) { return { providerRoomId, active: false, participantCount: 0, startedAt: null }; },
};
