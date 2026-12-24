/**
 * Super Admin → Verification → a purpose's editor: turning its global rate
 * limit on and saving sends the two numbers the fields show, untouched ones
 * included (nothing is stored for them while the limit is off).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }) }));
// Every tab's content at once: which tab is open is not what this is about.
vi.mock('@/components/ui/tabs', () => ({
  Tabs: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  TabsList: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  TabsTrigger: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  TabsContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const AdminVerificationPage = (await import('@/pages/admin/VerificationPage')).default;

const limits = { otpLength: 6, otpTtlSeconds: 300, maxVerificationAttempts: 5, resendCooldownSeconds: 60, maxSendsPerWindow: 5, rateWindowSeconds: 3600, proofTtlSeconds: 600 };
const purpose = {
  purpose: 'signup_email',
  settings: { ...limits, purpose: 'signup_email', adminEnabled: false, globalRateLimitEnabled: false, globalRateLimitMaxPerWindow: null, globalRateLimitWindowSeconds: null, defaultLocale: 'en', revision: 1, updatedBy: null, updatedAt: '' },
  gates: { adminEnabled: false, consumerImplemented: true, deploymentAllowlisted: true, databaseEnabled: true, effectiveEnabled: false },
  baseline: limits,
};

afterEach(() => vi.unstubAllGlobals());

describe("a purpose's global rate limit", () => {
  it('switched on and saved is what the fields show', async () => {
    const puts: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const reply = (status: number, json: unknown) => ({ ok: status < 400, status, json: async () => json });
      if (init?.method === 'PUT') { puts.push(JSON.parse(String(init.body))); return reply(200, { settings: purpose.settings, effectiveEnabled: false }); }
      if (url.endsWith('/overview')) return reply(200, { readiness: { status: 'configured', configuredKeyVersions: [], purposes: [] }, purposes: [purpose], platformCeilings: limits });
      if (url.endsWith('/purposes/signup_email')) return reply(200, { ...purpose, platformCeilings: limits });
      return reply(500, { error: 'not_here' });
    }));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AdminVerificationPage /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'admin.verification.table.edit' }));
    fireEvent.click(await screen.findByLabelText('admin.verification.editor.globalRateLimitEnabled'));
    const shown = ['globalRateLimitMaxPerWindow', 'globalRateLimitWindowSeconds']
      .map((field) => Number((screen.getByLabelText(`admin.verification.editor.${field}`) as HTMLInputElement).value));
    fireEvent.click(screen.getByRole('button', { name: 'admin.verification.editor.save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ globalRateLimitEnabled: true, globalRateLimitMaxPerWindow: shown[0], globalRateLimitWindowSeconds: shown[1] });
  });
});
