/**
 * The platform admins (`user_roles.role = 'admin'`) and their addresses, for
 * a mail that goes to every one of them: the AI model alert
 * (ai/healthAlerts.ts) and waiting card-to-card requests
 * (billing/account/cardTransferMail.ts). Empty when none can be read.
 */
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';

export interface PlatformAdmin {
  id: string;
  email: string;
}

export async function platformAdmins(config: ServerConfig): Promise<PlatformAdmin[]> {
  const sb = getServiceClient(config);
  const { data: roles, error } = await sb.from('user_roles').select('user_id').eq('role', 'admin');
  if (error || !roles?.length) return [];
  const ids = [...new Set((roles as Array<{ user_id: string }>).map((r) => r.user_id).filter(Boolean))];
  const { data: profiles } = await sb.from('profiles').select('id, email').in('id', ids);
  return ((profiles ?? []) as Array<{ id: string; email: string | null }>)
    .filter((p) => typeof p.email === 'string' && p.email.includes('@'))
    .map((p) => ({ id: p.id, email: p.email as string }));
}
