/**
 * The invitation e-mail as the worker builds it, and what it does with the
 * result (server/services/invitations/worker.ts). No database: the RPCs and
 * sendEmail are stood in for; the real lifecycle and fault semantics are in
 * the integration suites.
 *
 *   - every value goes as typed and the email core escapes it for the HTML
 *     part alone: "A&B" in a subject, and the link's "&p=e" in the text
 *     part, used to read "A&amp;B" and "&amp;p=e";
 *   - {role} is the role's name as the panel shows it ("Operator", never
 *     "agent"), and {expiry} the invitation's end in the reader's calendar, on
 *     the edition's clock (Tehran; UTC in the International one, and said);
 *     both, and "a team member" for an inviter with no name, go in every
 *     language (localizedData), since the core picks the template's language
 *     at send time;
 *   - {brand} is left to the email service (the platform's own name): the
 *     workspace's name never stands in for the brand of a mail sent From the
 *     platform;
 *   - {inviter} is the inviter's name, or "a team member" in the mail's
 *     language, never blank;
 *   - a failure that can only repeat ends the job at once (unconfigured, or
 *     permanently_failed); one that can pass is retried on the email
 *     outbox's schedule (a minute after the first attempt).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  jobHanded: false,
  completions: [] as Array<Record<string, unknown>>,
  inviter: 'Dana Admin' as string | null,
  locale: 'en',
  workspaceName: 'A&B "Co" <x>',
  expiresAt: '2026-11-06T10:00:00Z' as string | null,
  sendEmail: vi.fn(),
  /** The platform's visitor languages (server/services/platformRegion.ts); null: every language. */
  visitorLocales: null as string[] | null,
  edition: 'international' as 'iran' | 'international' | null,
  /** An OTP job is handed out instead of the invitation's, at this attempt. */
  otpAttempt: 0,
  otpFailures: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'claim_invitation_jobs') {
        const channels = args._channels as string[];
        if (h.otpAttempt > 0) {
          if (!channels.includes('otp_email') || h.jobHanded) return { data: [], error: null };
          h.jobHanded = true;
          // attempt_count as claim_invitation_jobs returns it: this attempt included.
          return {
            data: [{
              id: 'job-otp', claim_token: 'claim-otp', channel: 'otp_email', invitation_id: 'inv-1', locale: h.locale,
              attempt_count: h.otpAttempt, max_attempts: 3, notification_generation: 1,
            }],
            error: null,
          };
        }
        if (!channels.includes('email') || h.jobHanded) return { data: [], error: null };
        h.jobHanded = true;
        return {
          data: [{
            id: 'job-1', claim_token: 'claim-1', channel: 'email', invitation_id: 'inv-1', locale: h.locale,
            attempt_count: 1, max_attempts: 8, derivation_key_version: 1, notification_generation: 1, email_token_generation: 1,
          }],
          error: null,
        };
      }
      if (fn === 'wi_prepare_invitation_job') {
        return {
          data: {
            cancelled: false, email: 'invitee@example.org', phone: '', first_name: 'Sam\nLee', workspace_name: h.workspaceName,
            // The keys the database function answers with: no time zone among them.
            workspace_id: 'ws-1', role: 'agent', locale: h.locale, expires_at: h.expiresAt,
          },
          error: null,
        };
      }
      if (fn === 'wi_job_still_sendable') return { data: true, error: null };
      if (fn === 'wi_otp_job_sendable') {
        return {
          data: { sendable: true, key_version: 1, invitation_id: 'inv-1', otp_id: 'otp-1', locale: h.locale, workspace_id: 'ws-1', email: 'invitee@example.org' },
          error: null,
        };
      }
      if (fn === 'wi_fail_otp_job_atomic') {
        h.otpFailures.push(args);
        return { data: { applied: true }, error: null };
      }
      if (fn === 'wi_complete_invitation_job') {
        h.completions.push(args);
        return { data: { applied: true }, error: null };
      }
      return { data: null, error: null };
    },
    from: (table: string) => {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => {
          if (table === 'workspace_invitations') return { data: { created_by: 'user-1' }, error: null };
          if (table === 'profiles') return { data: { full_name: h.inviter }, error: null };
          return { data: null, error: null };
        },
      };
      return builder;
    },
  }),
}));
vi.mock('../../server/services/email/index.js', () => ({ sendEmail: h.sendEmail }));
vi.mock('../../server/services/platformRegion.js', () => ({
  getPlatformEditionOrNull: async () => h.edition,
  clampLocaleToPlatformRegion: async (_config: unknown, locale: string) =>
    !h.visitorLocales || h.visitorLocales.includes(locale) ? locale : h.visitorLocales[0],
}));
vi.mock('../../server/services/invitations/tokens.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../server/services/invitations/tokens.js')>()),
  currentKeyVersion: () => 1,
  hasDerivationKey: () => true,
  deriveEmailToken: () => 'tok123',
  hasOtpKey: () => true,
  deriveOtpCode: () => '123456',
  resolveAppBaseUrl: async () => 'https://app.example.com',
}));

const worker = await import('../../server/services/invitations/worker.js');
const { fillEmailTemplate } = await vi.importActual<typeof import('../../server/services/email/index.js')>('../../server/services/email/index.js');
const CONFIG = {} as never;

async function runOnce(result: Record<string, unknown>) {
  h.sendEmail.mockResolvedValue(result);
  await worker.drainInvitationJobs(CONFIG, { runMaintenance: false });
  return { request: h.sendEmail.mock.calls[0]?.[1] as Record<string, Record<string, string> & Record<string, Record<string, string>>>, completion: h.completions[0] };
}

beforeEach(() => {
  h.jobHanded = false;
  h.completions.length = 0;
  h.inviter = 'Dana Admin';
  h.locale = 'en';
  h.expiresAt = '2026-11-06T10:00:00Z';
  h.sendEmail.mockReset();
  h.visitorLocales = null;
  h.edition = 'international';
  h.otpAttempt = 0;
  h.otpFailures.length = 0;
});

describe('the invitation e-mail', () => {
  it('raw values for the subject and text, escaped by the core for the HTML, and the platform\'s own brand', async () => {
    const { request } = await runOnce({ success: true, provider: 'smtp', id: 'q1' });
    expect(request.templateData).toEqual({
      name: 'Sam Lee',
      workspace: 'A&B "Co" <x>',
      inviter: 'Dana Admin',
      action_url: 'https://app.example.com/invite#token=tok123&p=e',
      role: 'Operator',
      expiry: 'November 6, 2026 at 10:00 AM UTC',
    });
    expect(request).not.toHaveProperty('htmlData');
    expect(request.templateData).not.toHaveProperty('brand');
    // What the core makes of them: the HTML part escaped, the rest as typed.
    const filled = fillEmailTemplate(
      { subject: 'Join {workspace}', html_body: '<p>{workspace}</p><a href="{action_url}">x</a>', text_body: '{workspace} {action_url}' },
      request.templateData,
    );
    expect(filled.subject).toBe('Join A&B "Co" <x>');
    expect(filled.html).toBe('<p>A&amp;B &quot;Co&quot; &lt;x&gt;</p><a href="https://app.example.com/invite#token=tok123&amp;p=e">x</a>');
    expect(filled.text).toBe('A&B "Co" <x> https://app.example.com/invite#token=tok123&p=e');
  });

  it('the role\'s name and the end date in every language the template may be sent in', async () => {
    const { request } = await runOnce({ success: true, provider: 'smtp' });
    expect(Object.keys(request.localizedData).sort()).toEqual(['en', 'fa', 'tr']);
    expect(request.localizedData.fa.role).toBe('اپراتور');
    expect(request.localizedData.tr.role).toBe('Operatör');
    expect(request.localizedData.en.role).toBe('Operator');
    // The International edition (mocked): Gregorian, also in Persian.
    expect(request.localizedData.fa.expiry).toContain('۲۰۲۶');
    expect(request.localizedData.tr.expiry).toContain('2026');
    // UTC is not the reader's own clock: every language names it, as the compiled fallback does.
    for (const lc of ['en', 'fa', 'tr']) expect(request.localizedData[lc].expiry).toContain('UTC');
    expect(request.text).toContain('10:00 AM UTC');
    // The inviter has a name: no fallback words for it.
    expect(request.localizedData.fa).not.toHaveProperty('inviter');
  });

  it.each(['iran', null] as const)('the end is told on Tehran\'s clock in the Iranian edition (and while the edition is unknown): %s', async (edition) => {
    h.edition = edition;
    h.locale = 'fa';
    h.expiresAt = '2026-12-30T21:15:00Z';
    const { request } = await runOnce({ success: true, provider: 'smtp' });
    // 21:15 UTC is 00:45 of the next day there.
    expect(request.templateData.expiry).toContain('۱۰ دی ۱۴۰۵');
    expect(request.templateData.expiry).toMatch(/۰?۰:۴۵/);
    expect(request.localizedData.en.expiry).toBe('December 31, 2026 at 12:45 AM');
    // The compiled fallback says the same.
    expect(request.text).toContain('۱۰ دی ۱۴۰۵');
  });

  it('an invitation with no end date says so, in each language', async () => {
    h.expiresAt = null;
    const { request } = await runOnce({ success: true, provider: 'smtp' });
    expect(request.localizedData.en.expiry).toBe('No expiry');
    expect(request.localizedData.fa.expiry).toBe('بدون انقضا');
    expect(request.localizedData.tr.expiry).toBe('Süresiz');
  });

  it('so does one made without an expiry, which is stored a hundred years ahead', async () => {
    h.expiresAt = new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000).toISOString();
    const { request } = await runOnce({ success: true, provider: 'smtp' });
    expect(request.templateData.expiry).toBe('No expiry');
    expect(request.localizedData.fa.expiry).toBe('بدون انقضا');
    expect(request.localizedData.tr.expiry).toBe('Süresiz');
    // The compiled fallback names no end date either.
    expect(request.text).not.toMatch(/valid until/);
  });

  it('names "a team member" in the mail\'s language when the inviter has no name', async () => {
    h.inviter = null;
    h.locale = 'fa';
    const { request } = await runOnce({ success: true, provider: 'smtp' });
    expect(request.templateData.inviter).toBe('یکی از اعضای تیم');
    expect(request.localizedData.en.inviter).toBe('A team member');
    expect(request.localizedData.fa.inviter).toBe('یکی از اعضای تیم');
  });
});

describe('what the worker does with the result', () => {
  it('accepted by the provider', async () => {
    const { completion } = await runOnce({ success: true, provider: 'smtp', id: 'q1' });
    expect(completion).toMatchObject({ _outcome: 'provider_accepted', _provider_name: 'smtp', _provider_message_id: 'q1' });
  });

  it('a provider missing its settings is unconfigured at once, whatever its name', async () => {
    const { completion } = await runOnce({ success: false, provider: 'smtp', errorCode: 'unconfigured', permanent: true, error: 'unconfigured: from_email is missing' });
    expect(completion).toMatchObject({ _outcome: 'unconfigured', _error_code: 'EMAIL_PROVIDER_UNCONFIGURED' });
  });

  it('a refused or suppressed address ends the job at once instead of using up its attempts', async () => {
    const { completion } = await runOnce({ success: false, provider: 'smtp', errorCode: 'suppressed', permanent: true, error: 'suppressed: bounced' });
    expect(completion).toMatchObject({ _outcome: 'permanently_failed', _error_code: 'EMAIL_SEND_FAILED' });
  });

  it('a failure that can pass is retried on the outbox schedule', async () => {
    const { completion } = await runOnce({ success: false, provider: 'smtp', errorCode: 'timeout', permanent: false, error: 'timeout: no answer' });
    expect(completion).toMatchObject({ _outcome: 'retry', _error_code: 'EMAIL_SEND_FAILED', _retry_in_seconds: 60 });
  });
});

describe('the one-time code mail', () => {
  const outage = { success: false, provider: 'smtp', errorCode: 'timeout', permanent: false, error: 'timeout: no answer' };

  it('is tried as many times as its job allows: the second failure that can pass is retried, the code kept', async () => {
    h.otpAttempt = 2;
    const { completion } = await runOnce(outage);
    expect(completion).toMatchObject({ _outcome: 'retry', _error_code: 'OTP_SEND_FAILED', _retry_in_seconds: 60 });
    expect(h.otpFailures).toEqual([]);
  });

  it('the last attempt ends the job and the code', async () => {
    h.otpAttempt = 3;
    await runOnce(outage);
    expect(h.completions).toEqual([]);
    expect(h.otpFailures).toMatchObject([{ _outcome: 'permanently_failed', _error_code: 'OTP_SEND_FAILED' }]);
  });
});

describe("the invitee's language is the mail's, not the inviter's dashboard language", () => {
  // A WebYar inviter may use an English dashboard (shared/panelLanguages.ts)
  // while the platform's mail is Persian only (resolveEmailScope): what the
  // invitee reads follows the mail; the failure the inviter reads keeps theirs.
  it('Persian-only visitor languages and an English inviter: the mail is asked for in Persian', async () => {
    h.visitorLocales = ['fa'];
    const { request } = await runOnce({ success: true, provider: 'smtp', id: 'q1' });
    expect((request as unknown as { locale: string }).locale).toBe('fa');
    expect(request.templateData.role).toBe('اپراتور');
  });

  it('the failure recorded for the inviter stays in the inviter\'s language', async () => {
    h.visitorLocales = ['fa'];
    const { completion } = await runOnce({ success: false, provider: 'smtp', errorCode: 'timeout', permanent: false, error: 'timeout: no answer' });
    expect(String(completion._safe_error_message)).toMatch(/[A-Za-z]/);
    expect(String(completion._safe_error_message)).not.toMatch(/[\u0600-\u06FF]/);
  });

  it('a platform that offers the inviter\'s language keeps it', async () => {
    h.visitorLocales = ['en', 'tr'];
    const { request } = await runOnce({ success: true, provider: 'smtp', id: 'q1' });
    expect((request as unknown as { locale: string }).locale).toBe('en');
    expect(request.templateData.role).toBe('Operator');
  });
});
