/** The errors a page prints in itself: its own sentence for a code, never the code (src/lib/errorText.ts). */
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const redeem = vi.hoisted(() => vi.fn());
vi.mock('@/lib/impersonationApi', () => ({ redeemImpersonationToken: redeem }));
vi.mock('@/hooks/usePrivacyJobs', () => ({ useCancelPrivacyJob: () => ({ mutate: vi.fn(), isPending: false }), downloadExport: vi.fn() }));

import { I18nProvider } from '@/i18n';
import fa from '@/i18n/locales/fa';
import ImpersonatePage from '@/pages/auth/ImpersonatePage';
import { PrivacyJobsTable } from '@/components/privacy/PrivacyJobsTable';
import type { PrivacyJob } from '@/lib/privacy-api';

const show = (page: React.ReactNode) => render(
  <I18nProvider initialLocale="fa" initialTranslations={fa}><MemoryRouter initialEntries={['/x?token=t']}>{page}</MemoryRouter></I18nProvider>,
);
const failedJob = (error_message: string) => [{
  id: 'job-1', action: 'delete', subject_type: 'visitor', status: 'failed', error_message, resolved_identity: null,
  actor_user_id: 'user-000001', requested_at: '2026-01-01T00:00:00Z', completed_at: '2026-01-01T00:01:00Z', artifact_path: null,
}] as unknown as PrivacyJob[];

beforeEach(() => { redeem.mockReset(); });

describe('an error printed in the page', () => {
  it('is the page\'s own sentence, once, when the server answered a code', async () => {
    redeem.mockRejectedValue(new Error('impersonation_failed'));
    show(<ImpersonatePage />);
    expect(await screen.findAllByText(fa.impersonation.failedHint)).toHaveLength(1);
    expect(screen.queryByText(/impersonation_failed/)).toBeNull();
  });

  it('is the server\'s sentence when it is one, with the page\'s hint under it', async () => {
    redeem.mockRejectedValue(new Error('این پیوند قبلاً استفاده شده است.'));
    show(<ImpersonatePage />);
    expect(await screen.findByText('این پیوند قبلاً استفاده شده است.')).toBeTruthy();
    expect(screen.getByText(fa.impersonation.failedHint)).toBeTruthy();
  });

  it('says of a failed privacy job what can be done, never the stored reason', () => {
    show(<PrivacyJobsTable jobs={failedJob('anonymize: contacts failed: column "x" does not exist')} />);
    expect(screen.getByText(fa.settings.errors.generic)).toBeTruthy();
    expect(document.body.innerHTML).not.toMatch(/anonymize|does not exist/);
  });

  it('names who asked, keeps a code as it is written, and its last column has its own heading', () => {
    const [job] = failedJob('x');
    show(<PrivacyJobsTable showActor jobs={[{ ...job, actor_name: 'مینا رضایی', subject_email_hash: '3d5358d5aabbccdd' }]} />);
    expect(screen.getByRole('cell', { name: 'مینا رضایی' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/user-000|subject:/);
    const code = screen.getByText('3d5358d5…');
    expect([code.dir, code.hasAttribute('data-latin-digits')]).toEqual(['ltr', true]);
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(new Set(heads).size).toBe(heads.length);
    expect(screen.getAllByRole('cell')[0].textContent).toBe(`${fa.privacy.action.delete} (${fa.privacy.subjectType.visitor})`);
  });

  it('says when a privacy request has to be made for the contact', () => {
    show(<PrivacyJobsTable jobs={failedJob('This visitor belongs to more than one contact: ask for the contact itself')} />);
    expect(screen.getByText(fa.privacy.requests.severalContacts)).toBeTruthy();
  });
});
