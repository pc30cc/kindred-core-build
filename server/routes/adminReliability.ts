/**
 * Phase 7 — Admin reliability / SLA / business KPIs / workspace health API.
 * Mounted under /api/admin/reliability (admin-auth applied by adminRouter).
 */
import { Router } from 'express';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { readRows } from '../lib/pagedRows.js';
import { serverConfigOf } from '../lib/workspaceAuth.js';
import { z } from 'zod';

export const adminReliabilityRouter = Router();

const RANGE_MS: Record<string, number> = {
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

function rangeSince(range: string): string {
  return new Date(Date.now() - (RANGE_MS[range] ?? RANGE_MS['24h'])).toISOString();
}

// ─── SLA / reliability rollups ─────────────────────────────────────────────
adminReliabilityRouter.get('/sla', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const range = String(req.query.range || '24h');
    const scopeType = String(req.query.scope_type || 'platform');
    const since = rangeSince(range);
    const sb = getServiceClient(config);
    // Up to 2000 rows, page by page: the data layer caps a single read at
    // DATABASE_MAX_ROWS (1000). (bucket_hour, scope_key) is unique here.
    const { data, error } = await readRows<Record<string, unknown>>((from, to) => sb
      .from('sla_reliability_hourly')
      .select('*')
      .eq('scope_type', scopeType)
      .gte('bucket_hour', since)
      .order('bucket_hour', { ascending: false })
      .order('scope_key', { ascending: true })
      .range(from, to), 2000);
    if (error) return res.status(500).json({ error: error.message });
    const rows = data || [];
    const summary = {
      uptime_pct: avg(rows.map((r) => Number(r.uptime_pct))),
      realtime_availability_pct: avg(rows.map((r) => Number(r.realtime_availability_pct))),
      degraded_minutes: sum(rows.map((r) => Number(r.degraded_minutes))),
      forced_polling_minutes: sum(rows.map((r) => Number(r.forced_polling_minutes))),
      critical_alert_count: sum(rows.map((r) => Number(r.critical_alert_count))),
      warn_alert_count: sum(rows.map((r) => Number(r.warn_alert_count))),
      failover_count: sum(rows.map((r) => Number(r.failover_count))),
      recovery_count: sum(rows.map((r) => Number(r.recovery_count))),
      mean_failover_recovery_seconds: avg(
        rows.map((r) => Number(r.mean_failover_recovery_seconds)).filter((n: number) => n > 0),
      ),
    };
    res.json({ range, since, scope_type: scopeType, summary, rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error | null)?.message || 'Failed to load SLA data' });
  }
});

// ─── Business metrics rollups ──────────────────────────────────────────────
adminReliabilityRouter.get('/business', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const range = String(req.query.range || '24h');
    const since = rangeSince(range);
    const sb = getServiceClient(config);
    // Up to 5000 rows, page by page: the data layer caps a single read at
    // DATABASE_MAX_ROWS (1000). (bucket_hour, workspace_id) is the key.
    const { data, error } = await readRows<Record<string, unknown>>((from, to) => sb
      .from('business_metrics_hourly')
      .select('*')
      .gte('bucket_hour', since)
      .order('bucket_hour', { ascending: false })
      .order('workspace_id', { ascending: true })
      .range(from, to), 5000);
    if (error) return res.status(500).json({ error: error.message });
    const rows = data || [];
    // Unanswered and stale are what a workspace had open when its hour was
    // rolled up, not what happened in that hour: the newest row says it. The
    // rows are newest first.
    const newest = new Map<unknown, Record<string, unknown>>();
    for (const row of rows) if (!newest.has(row.workspace_id)) newest.set(row.workspace_id, row);
    const current = [...newest.values()];
    const summary = {
      new_conversations: sum(rows.map((r) => Number(r.new_conversations))),
      resolved_conversations: sum(rows.map((r) => Number(r.resolved_conversations))),
      unanswered_conversations: sum(current.map((r) => Number(r.unanswered_conversations))),
      stale_open_conversations: sum(current.map((r) => Number(r.stale_open_conversations))),
      messages_sent: sum(rows.map((r) => Number(r.messages_sent))),
      avg_first_response_p50: avg(
        rows.map((r) => Number(r.first_response_time_p50)).filter((n: number) => n > 0),
      ),
      avg_first_response_p95: avg(
        rows.map((r) => Number(r.first_response_time_p95)).filter((n: number) => n > 0),
      ),
      avg_resolution_seconds: avg(
        rows.map((r) => Number(r.avg_resolution_time_seconds)).filter((n: number) => n > 0),
      ),
    };
    res.json({ range, since, summary, rows });
  } catch (err) {
    res.status(500).json({ error: (err as Error | null)?.message || 'Failed to load business metrics' });
  }
});

// ─── Workspace health snapshots ────────────────────────────────────────────
//
// The workspace_health_snapshots family — the table, its monthly partitions,
// the _legacy table and the workspace_health_snapshot_compute() function —
// was dropped from the database. Every read here returned a 404 from
// PostgREST, which this handler turned into a 500, several times a minute.
//
// The ROUTE stays rather than being deleted, because the admin System page
// and ReliabilityPanel both fetch it: a 404 would break their render, while
// the empty payload below leaves them showing zero workspaces, which is the
// truth. The response keeps its exact shape so no client needs changing, and
// restoring the table is enough to bring the real data back.
adminReliabilityRouter.get('/workspace-health', async (_req, res) => {
  res.json({ counts: { healthy: 0, warning: 0, at_risk: 0 }, total: 0, latest: [], at_risk: [] });
});

// ─── SLO definitions ───────────────────────────────────────────────────────
adminReliabilityRouter.get('/slos', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const sb = getServiceClient(config);
    const { data, error } = await sb
      .from('slo_definitions')
      .select('*')
      .order('slug', { ascending: true });
    if (error) return res.status(500).json({ error: error.message });
    res.json({ slos: data || [] });
  } catch (err) {
    res.status(500).json({ error: (err as Error | null)?.message || 'Failed to load SLOs' });
  }
});

const sloPatchSchema = z.object({
  target_value: z.number().finite().optional(),
  window_seconds: z.number().int().positive().optional(),
  enabled: z.boolean().optional(),
});

adminReliabilityRouter.patch('/slos/:id', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const id = String(req.params.id);
    const patch = sloPatchSchema.parse(req.body);
    const sb = getServiceClient(config);
    const { data, error } = await sb
      .from('slo_definitions')
      .update(patch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) return res.status(400).json({ error: error.message });
    res.json({ slo: data });
  } catch (err) {
    res.status(400).json({ error: (err as Error | null)?.message || 'Failed to update SLO' });
  }
});

// ─── Manual rollup trigger (admin only) ────────────────────────────────────
adminReliabilityRouter.post('/rollup', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const sb = getServiceClient(config);
    const sla = await sb.rpc('sla_reliability_rollup_and_prune');
    const biz = await sb.rpc('business_metrics_rollup_and_prune');
    // A function that fails says so in `error`, it does not throw.
    const failures = [
      sla.error && `SLA: ${sla.error.message}`,
      biz.error && `Business: ${biz.error.message}`,
    ].filter(Boolean);
    if (failures.length > 0) return res.status(500).json({ error: failures.join('; ') });
    res.json({
      ok: true,
      sla: sla.data,
      business: biz.data,
      // workspace_health_snapshot_compute() no longer exists; the key is kept
      // so the admin client's response shape is unchanged.
      health: null,
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error | null)?.message || 'Rollup failed' });
  }
});

function sum(arr: number[]): number {
  return arr.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
}
function avg(arr: number[]): number | null {
  const cleaned = arr.filter((n) => Number.isFinite(n));
  if (cleaned.length === 0) return null;
  return cleaned.reduce((a, b) => a + b, 0) / cleaned.length;
}