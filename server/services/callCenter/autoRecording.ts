/**
 * Whether a call-centre call is recorded by itself once an operator answers
 * it. The accept asks it to start that recording (routes/callCenter.ts), and a
 * screen is not shown while it is about to (calls/screenShare.ts), so both
 * mean the same calls.
 *
 * Only a clean `disabled` state counts: a recording that failed is the
 * operator's to start again. The cheap switches are read first, so a workspace
 * that records nothing never pays for the plan's; what is asked last is what
 * the start itself reads (recording.ts), so a plan without recording records
 * nothing here either.
 */
import type { ServerConfig } from '../../config.js';
import { ENTRY_SOURCE_CALL_WIDGET } from '../../../shared/callCenter/entrySources.js';
import { computeRecordingCapability } from './recording.js';
import { getOrCreateWorkspaceSettings, getPlatformCallCenterSettings } from './settings.js';

export interface AnsweredCall {
  workspace_id: string;
  entry_source?: string | null;
  recording_state?: string | null;
  metadata?: unknown;
}

export async function recordsOnAnswer(config: ServerConfig, call: AnsweredCall): Promise<boolean> {
  if (call.entry_source !== ENTRY_SOURCE_CALL_WIDGET || String(call.recording_state || 'disabled') !== 'disabled') return false;
  const platform = await getPlatformCallCenterSettings(config);
  if (!platform.call_recording_enabled) return false;
  const workspace = await getOrCreateWorkspaceSettings(config, call.workspace_id);
  if (!workspace.recording_enabled) return false;
  const consent = (call.metadata as { recording?: { consent_given?: unknown } } | null | undefined)?.recording?.consent_given;
  if (workspace.recording_consent_required && !consent) return false;
  return (await computeRecordingCapability(config, call.workspace_id, platform, workspace)).effective_enabled;
}
