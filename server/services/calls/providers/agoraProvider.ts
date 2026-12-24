/**
 * Phase 8A.1 — Agora (external / cloud) provider stub.
 *
 * STRICT POSITIONING:
 *   - Agora is OPTIONAL and EXTERNAL. It is NOT part of the self-hosted
 *     provider family (LiveKit / Jitsi / Janus).
 *   - Never auto-included in the default failover order: the admin must
 *     explicitly select `agora_cloud` as primary or secondary in the
 *     Voice/Video control plane.
 *   - Its settings are kept in `app_runtime_config.call_agora_config`
 *     (agoraConfig.ts, managed via the admin UI).
 *
 * Token minting and the REST calls are deferred to the Agora integration
 * phase, and no client carries Agora's SDK: whatever is saved, it is never
 * ready, so a call goes to the next provider or is refused.
 */
import type { CallProvider } from './types.js';
import { CallProviderNotReadyError } from './types.js';

export const agoraProvider: CallProvider = {
  id: 'agora_cloud',
  supportsAudio: () => true,
  supportsVideo: () => true,
  supportsScreenShare: () => true,
  supportsRecording: () => false,

  async isReady() { return false; },
  async createRoom() { throw new CallProviderNotReadyError('agora_cloud', 'Agora adapter not implemented.'); },
  async closeRoom() { /* no-op */ },
  async createParticipantToken() { throw new CallProviderNotReadyError('agora_cloud', 'Agora adapter not implemented.'); },
  async revokeParticipant() { /* no-op */ },
  async startRecording() { throw new CallProviderNotReadyError('agora_cloud', 'Agora adapter not implemented.'); },
  async stopRecording(_c, recordingId) { return { recordingId, status: 'failed' as const }; },
  async getRoomState(_c, providerRoomId) { return { providerRoomId, active: false, participantCount: 0, startedAt: null }; },
};
