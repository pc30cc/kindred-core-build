import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';
/**
 * Phase 7 — Admin reliability / SLA / business / workspace-health client.
 * All endpoints require global admin (server-enforced).
 */
const API_BASE = RESOLVED_API_BASE;

export type Range = '1h' | '24h' | '7d' | '30d';

export interface SlaSummary {
  uptime_pct: number | null;
  realtime_availability_pct: number | null;
  degraded_minutes: number;
  forced_polling_minutes: number;
  critical_alert_count: number;
  warn_alert_count: number;
  failover_count: number;
  recovery_count: number;
  mean_failover_recovery_seconds: number | null;
}

export interface BusinessSummary {
  new_conversations: number;
  resolved_conversations: number;
  unanswered_conversations: number;
  stale_open_conversations: number;
  messages_sent: number;
  avg_first_response_p50: number | null;
  avg_first_response_p95: number | null;
  avg_resolution_seconds: number | null;
}

/** A row of sla_reliability_hourly. */
export interface SlaHourRow {
  bucket_hour: string;
  scope_type: string;
  scope_key: string;
  uptime_pct: number;
  realtime_availability_pct: number;
  degraded_minutes: number;
  forced_polling_minutes: number;
  critical_alert_count: number;
  warn_alert_count: number;
  failover_count: number;
  recovery_count: number;
  mean_failover_recovery_seconds: number | null;
  unhealthy_minutes: number;
  details: Record<string, unknown>;
}

/** A row of business_metrics_hourly: one workspace's hour. */
export interface BusinessHourRow {
  bucket_hour: string;
  workspace_id: string;
  new_conversations: number;
  resolved_conversations: number;
  reopened_conversations: number;
  unanswered_conversations: number;
  stale_open_conversations: number;
  avg_conversation_duration_seconds: number | null;
  avg_messages_per_conversation: number | null;
  first_response_time_p50: number | null;
  first_response_time_p95: number | null;
  next_response_time_p50: number | null;
  next_response_time_p95: number | null;
  messages_sent: number;
  active_operators: number;
  active_conversations: number;
  visitor_to_conversation_rate: number | null;
  conversation_to_resolution_rate: number | null;
  avg_resolution_time_seconds: number | null;
  support_load_score: number | null;
}

export interface WorkspaceHealthRow {
  id: string;
  workspace_id: string;
  captured_at: string;
  health_score: number;
  state: 'healthy' | 'warning' | 'at_risk';
  components: Record<string, number>;
}

export interface SloDefinition {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  scope_type: string;
  metric_key: string;
  target_type: 'min' | 'max';
  target_value: number;
  window_seconds: number;
  enabled: boolean;
  is_builtin: boolean;
}

export async function fetchSla(range: Range = '24h', scope_type = 'platform') {
  const r = await fetch(`${API_BASE}/api/admin/reliability/sla?range=${range}&scope_type=${scope_type}`, { credentials: 'include' });
  if (!r.ok) throw new Error(`SLA load failed: ${r.status}`);
  return r.json() as Promise<{ range: Range; summary: SlaSummary; rows: SlaHourRow[] }>;
}

export async function fetchBusinessMetrics(range: Range = '24h') {
  const r = await fetch(`${API_BASE}/api/admin/reliability/business?range=${range}`, { credentials: 'include' });
  if (!r.ok) throw new Error(`Business metrics load failed: ${r.status}`);
  return r.json() as Promise<{ range: Range; summary: BusinessSummary; rows: BusinessHourRow[] }>;
}

export async function fetchWorkspaceHealth() {
  const r = await fetch(`${API_BASE}/api/admin/reliability/workspace-health`, { credentials: 'include' });
  if (!r.ok) throw new Error(`Workspace health load failed: ${r.status}`);
  return r.json() as Promise<{
    counts: { healthy: number; warning: number; at_risk: number };
    total: number;
    latest: WorkspaceHealthRow[];
    at_risk: WorkspaceHealthRow[];
  }>;
}

export async function fetchSlos() {
  const r = await fetch(`${API_BASE}/api/admin/reliability/slos`, { credentials: 'include' });
  if (!r.ok) throw new Error(`SLOs load failed: ${r.status}`);
  return r.json() as Promise<{ slos: SloDefinition[] }>;
}

export async function updateSlo(
  id: string,
  patch: Partial<Pick<SloDefinition, 'target_value' | 'window_seconds' | 'enabled'>>,
) {
  const r = await fetch(`${API_BASE}/api/admin/reliability/slos/${id}`, {
    credentials: 'include',
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!r.ok) throw new Error(`SLO update failed: ${r.status}`);
  return r.json();
}

export async function triggerReliabilityRollup() {
  const r = await fetch(`${API_BASE}/api/admin/reliability/rollup`, { credentials: 'include', method: 'POST' });
  if (!r.ok) {
    const body = (await r.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || `Rollup failed: ${r.status}`);
  }
  return r.json();
}