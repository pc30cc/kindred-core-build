/**
 * Settings → Team: the actions of an invitation show for whom the database
 * lets act on it. An admin manages every invitation but another admin's,
 * which is the owner's.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const me = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/i18n', () => ({
  useI18n: () => ({ locale: 'en', dir: 'ltr', t: (key: string) => key }),
  useTranslation: () => ({ locale: 'en', dir: 'ltr', t: (key: string) => key }),
}));

import { InvitationManagement } from '@/features/invitations/InvitationManagement';

const row = (role: string) => ({
  id: `inv-${role}`, status: 'pending', role, member_type: role === 'admin' ? 'staff' : 'customer_facing', first_name: role, last_name: 'X',
  invited_email_normalized: `${role}@example.test`, expires_at: null, created_at: '2026-12-01T00:00:00Z',
});

async function menusFor(role: string): Promise<number> {
  me.role = role;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(
    url.includes('workspace-members') ? { members: [{ user_id: 'me', role }] } : { invitations: [row('admin'), row('agent')] },
  ), { status: 200, headers: { 'content-type': 'application/json' } })));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <InvitationManagement workspaceId="ws-1" mode="staff" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getAllByTestId('invitation-details-toggle')).toHaveLength(2));
  return screen.getAllByTestId('invitation-actions').length;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('who sees an invitation\'s actions', () => {
  it('an admin: not on another admin\'s invitation', async () => { expect(await menusFor('admin')).toBe(1); });
  it('the owner: on every one', async () => { expect(await menusFor('owner')).toBe(2); });
});
