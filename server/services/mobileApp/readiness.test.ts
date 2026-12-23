import { describe, expect, it } from 'vitest';
import { evaluateReadiness, summarize, type ReadinessInput } from './readiness.js';
import { MOBILE_APP_DEFAULTS, type MobileAppSettings } from './settings.js';

function input(overrides: Partial<MobileAppSettings> = {}, rest: Partial<ReadinessInput> = {}): ReadinessInput {
  return {
    settings: { ...MOBILE_APP_DEFAULTS, ...overrides },
    apnsConfigured: true,
    apnsSandbox: false,
    nativeProjectAvailable: true,
    appIconPresent: true,
    privacyManifestFilePresent: true,
    privacyApiTypes: ['UserDefaults', 'FileTimestamp', 'DiskSpace'],
    privacyDataTypes: [],
    pushEntitlementPresent: true,
    backgroundModes: ['audio'],
    requiresLogin: true,
    ...rest,
  };
}

function verdict(checks: ReturnType<typeof evaluateReadiness>, id: string) {
  const check = checks.find((c) => c.id === id);
  if (!check) throw new Error(`no such check: ${id}`);
  return check.status;
}

describe('App Store readiness', () => {
  it('fails the placeholder bundle identifier the template ships with', () => {
    expect(verdict(evaluateReadiness(input({ bundle_id: 'com.example.app' })), 'bundleId')).toBe('fail');
    expect(verdict(evaluateReadiness(input({ bundle_id: 'com.acme.support' })), 'bundleId')).toBe('pass');
  });

  it('requires a ten-character team id', () => {
    expect(verdict(evaluateReadiness(input({ apple_team_id: null })), 'teamId')).toBe('fail');
    expect(verdict(evaluateReadiness(input({ apple_team_id: 'SHORT' })), 'teamId')).toBe('fail');
    expect(verdict(evaluateReadiness(input({ apple_team_id: 'KB548B4TUJ' })), 'teamId')).toBe('pass');
  });

  it('rejects a purpose string that does not explain why the data is used', () => {
    const vague = evaluateReadiness(input({ usage_camera: 'Camera access' }));
    expect(verdict(vague, 'usageCamera')).toBe('fail');
    // The shipped default already reads as a full sentence.
    expect(verdict(evaluateReadiness(input()), 'usageCamera')).toBe('pass');
  });

  it('does not ask for a purpose string for a capability that is off', () => {
    const checks = evaluateReadiness(input({ cap_location: false, usage_location: null }));
    expect(verdict(checks, 'usageLocation')).toBe('pass');
  });

  it('demands the tracking string only when the app asks for tracking', () => {
    expect(verdict(evaluateReadiness(input()), 'trackingPermission')).toBe('pass');
    expect(verdict(evaluateReadiness(input({ att_enabled: true })), 'trackingPermission')).toBe('fail');
  });

  it('treats IDFA without the tracking prompt as a failure', () => {
    expect(verdict(evaluateReadiness(input({ uses_idfa: true })), 'idfaDeclaration')).toBe('fail');
  });

  it('reports a file it cannot see as manual rather than failed', () => {
    const checks = evaluateReadiness(input({}, { nativeProjectAvailable: false, appIconPresent: false }));
    expect(verdict(checks, 'appIcon')).toBe('manual');
  });

  it('fails a missing icon when the project IS checked out', () => {
    expect(verdict(evaluateReadiness(input({}, { appIconPresent: false })), 'appIcon')).toBe('fail');
  });

  it('wants the APNs key on the server, on the production gateway', () => {
    expect(verdict(evaluateReadiness(input()), 'pushServerCredentials')).toBe('pass');
    expect(verdict(evaluateReadiness(input({}, { apnsConfigured: false })), 'pushServerCredentials')).toBe('fail');
    // A sandbox gateway rejects the tokens of TestFlight and App Store builds.
    const sandbox = evaluateReadiness(input({}, { apnsSandbox: true }));
    expect(verdict(sandbox, 'pushServerCredentials')).toBe('fail');
    expect(sandbox.find((c) => c.id === 'pushServerCredentials')?.evidence).toBe('sandbox');
    expect(
      verdict(evaluateReadiness(input({ cap_push_notifications: false }, { apnsConfigured: false })), 'pushServerCredentials'),
    ).toBe('pass');
  });

  it('reads the push capability from the native project\'s entitlements', () => {
    expect(verdict(evaluateReadiness(input()), 'pushCapability')).toBe('pass');
    expect(verdict(evaluateReadiness(input({}, { pushEntitlementPresent: false })), 'pushCapability')).toBe('fail');
    expect(
      verdict(evaluateReadiness(input({}, { nativeProjectAvailable: false, pushEntitlementPresent: false })), 'pushCapability'),
    ).toBe('manual');
  });

  it('flags a silent-push background mode the app never uses', () => {
    expect(verdict(evaluateReadiness(input()), 'pushBackgroundMode')).toBe('pass');
    const declared = evaluateReadiness(input({}, { backgroundModes: ['audio', 'remote-notification'] }));
    expect(verdict(declared, 'pushBackgroundMode')).toBe('fail');
    // The setting of that name is the old Capacitor shell's, not the app's.
    expect(verdict(evaluateReadiness(input({ cap_background_remote_notifications: false })), 'pushBackgroundMode')).toBe('pass');
  });

  it('no longer asks for Firebase files the native app does not use', () => {
    const ids = evaluateReadiness(input()).map((c) => c.id);
    expect(ids).not.toContain('pushFirebasePlist');
    expect(ids).not.toContain('pushApnsKey');
  });

  it('requires a demo account while the app is behind a login', () => {
    expect(verdict(evaluateReadiness(input()), 'demoAccount')).toBe('fail');
    expect(
      verdict(evaluateReadiness(input({ demo_account_username: 'review@acme.test' })), 'demoAccount'),
    ).toBe('pass');
  });

  it('accepts an acknowledgement only for a manual requirement', () => {
    const acknowledged = evaluateReadiness(
      input({ checklist: { screenshots: { done: true } } }),
    );
    expect(verdict(acknowledged, 'screenshots')).toBe('pass');
  });

  it('marks what an acknowledgement settles, and an acknowledgement settles exactly that', () => {
    // Nothing on the project or the push side known: every kind of `manual` is in the list.
    const bare = input({ supports_dark_mode: false, cap_push_notifications: false, contains_third_party_content: true }, { nativeProjectAvailable: false });
    const before = evaluateReadiness(bare);
    const settled = before.filter((c) => c.acknowledgeable).map((c) => c.id);
    expect(settled).toEqual([
      'screenshots', 'demoAccountPassword', 'ageRating', 'storeDescription', 'keywords', 'contentRights',
      'minimumFunctionality', 'dataSafetyAccuracy', 'crashFree', 'deviceTested',
    ]);
    // Acknowledge every check there is: only those move, and only to `pass`.
    const checklist = Object.fromEntries(before.map((c) => [c.id, { done: true }]));
    const after = evaluateReadiness({ ...bare, settings: { ...bare.settings, checklist } });
    expect(after.filter((c, i) => c.status !== before[i].status).map((c) => c.id)).toEqual(settled);
    for (const id of settled) expect(verdict(after, id)).toBe('pass');
    // The Apple id clears this one, not a tick.
    expect(verdict(after, 'appStoreConnectRecord')).toBe('manual');
    // What needs no confirmation offers none.
    const none = evaluateReadiness(input({ demo_account_required: false, contains_third_party_content: false }));
    expect(none.filter((c) => c.acknowledgeable).map((c) => c.id)).not.toContain('contentRights');
    expect(none.filter((c) => c.acknowledgeable).map((c) => c.id)).not.toContain('demoAccountPassword');
  });

  it('blocks submission while any blocker is open and clears once none are', () => {
    const blocked = summarize(evaluateReadiness(input()));
    expect(blocked.submittable).toBe(false);
    expect(blocked.blockers).toBeGreaterThan(0);

    const clean = summarize(
      evaluateReadiness(
        input({
          bundle_id: 'com.acme.support',
          apple_team_id: 'KB548B4TUJ',
          apple_app_id: '1234567890',
          app_sku: 'acme-support',
          privacy_policy_url: 'https://acme.test/privacy',
          support_url: 'https://acme.test/support',
          copyright: '2026 Acme Ltd',
          review_contact_name: 'Sara',
          review_contact_email: 'sara@acme.test',
          review_contact_phone: '+905551112233',
          review_notes: 'Sign in with the demo account; the inbox loads on launch.',
          demo_account_username: 'review@acme.test',
          data_collection: { types: ['contactInfo'] },
          checklist: Object.fromEntries(
            [
              'screenshots', 'ageRating', 'storeDescription', 'keywords', 'demoAccountPassword',
              'dataSafetyAccuracy', 'crashFree', 'deviceTested',
            ].map((key) => [key, { done: true }]),
          ),
        }),
      ),
    );
    expect(clean.blockers).toBe(0);
    expect(clean.submittable).toBe(true);
  });
  it('takes the privacy manifest from the app itself, not from a setting', () => {
    // Nothing on the Privacy tab writes `privacy_manifest`; the file is what
    // Apple reads on upload, so it is what passes or fails this.
    expect(verdict(evaluateReadiness(input()), 'privacyManifest')).toBe('pass');
    expect(verdict(evaluateReadiness(input({}, { privacyApiTypes: [] })), 'privacyManifest')).toBe('fail');
    expect(verdict(evaluateReadiness(input({}, { privacyManifestFilePresent: false })), 'privacyManifest')).toBe('fail');
    expect(verdict(evaluateReadiness(input({}, { nativeProjectAvailable: false })), 'privacyManifest')).toBe('manual');
  });

  it('wants every category the manifest collects in ticked on the Privacy tab', () => {
    const manifest = { privacyDataTypes: ['EmailAddress', 'Name', 'UserID', 'DeviceID', 'CustomerSupport', 'AudioData'] };
    const answered = (types: string[], collects = true) =>
      evaluateReadiness(input({ collects_data: collects, data_collection: { types } }, manifest)).find(
        (check) => check.id === 'privacyNutritionLabels',
      )!;

    expect(answered([]).status).toBe('fail');
    expect(answered(['contactInfo']).status).toBe('fail');
    expect(answered(['contactInfo']).evidence).toBe('identifiers, userContent');
    expect(answered(['contactInfo', 'identifiers', 'userContent']).status).toBe('pass');
    expect(answered(['contactInfo', 'identifiers', 'userContent'], false).status).toBe('fail');

    // Without the project to read, any declaration still passes.
    const blind = evaluateReadiness(input({ collects_data: true, data_collection: { types: ['contactInfo'] } }, { nativeProjectAvailable: false }));
    expect(verdict(blind, 'privacyNutritionLabels')).toBe('pass');
  });
});
