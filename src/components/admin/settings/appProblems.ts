/**
 * What cannot be saved yet on Super Admin → Windows app and Mobile app: a
 * mirror of the servers' rules (server/routes/adminDesktopApp.ts and
 * adminMobileApp.ts). One list serves the field (its words, and the red
 * border) and the save bar, so a field is never red without a word at it.
 * The Mac app page has its own, macosModel.ts.
 */
import { useTranslation, type TranslationKey } from '@/i18n';
import { fieldProblemText } from '@/lib/refusedFields';
import type { FieldProblem, FieldProblemCode } from '../../../../shared/platformFields';
import type { DesktopAppSettings } from '@/hooks/useDesktopApp';
import type { MobileAppSettings } from '@/hooks/useMobileApp';
import { isValidDateOrEmpty } from '@/components/admin/macos/macosModel';
import {
  FIREBASE_ANDROID_APP_ID, FIREBASE_API_KEY, FIREBASE_PROJECT_ID, FIREBASE_SENDER_ID, firebaseProjectsMatch,
} from '@/components/admin/mobile/android/googleServices';
import { httpsInvalid, PACING_MAX, supportLinkInvalid } from '@/components/admin/mobile/fieldRules';
import { isValidUrl } from './links';

/** One field that would be refused, the name it has on the page, and the tab it is on. */
export interface AppProblem extends FieldProblem {
  tab: string;
  label: TranslationKey;
  /** On the mobile page: the app whose tabs hold it; none when both do. */
  platform?: 'ios' | 'android';
}

type Wrong = false | null | '' | Pick<FieldProblem, 'code' | 'limit'>;

const wrong = (is: boolean, code: FieldProblemCode): Wrong => is && { code };
const https = (value: string | null | undefined) => wrong(httpsInvalid(value), 'https_address');
const format = (value: string | null | undefined, pattern: RegExp, code: FieldProblemCode = 'invalid') =>
  wrong(!!value?.trim() && !pattern.test(value.trim()), code);
const needed = (value: string | null | undefined, pattern: RegExp, code: FieldProblemCode = 'invalid') =>
  (value?.trim() ? format(value, pattern, code) : { code: 'required' } as const);
const within = (value: number, min: number, max: number): Wrong =>
  value < min ? { code: 'too_small', limit: min } : value > max ? { code: 'too_big', limit: max } : wrong(!Number.isInteger(value), 'invalid');
const tooLong = (value: string | null | undefined, max: number): Wrong =>
  (value ?? '').trim().length > max && { code: 'too_long', limit: max };

type Rule = [field: string, place: Pick<AppProblem, 'tab' | 'platform'>, label: string, wrong: Wrong];
const problemsOf = (rules: Rule[]): AppProblem[] => rules.flatMap(([field, place, label, found]) =>
  (found ? [{ field, ...place, label: label as TranslationKey, ...found }] : []));

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export function desktopProblems(s: DesktopAppSettings): AppProblem[] {
  const updates = { tab: 'updates' };
  const behaviour = { tab: 'behaviour' };
  const U = 'admin.desktopApp.updates';
  const B = 'admin.desktopApp.behaviour';
  return problemsOf([
    ['update_feed_url', updates, `${U}.feedUrl`, https(s.update_feed_url)],
    ['download_url', updates, `${U}.downloadUrl`, https(s.download_url)],
    ['latest_version', updates, `${U}.latestVersion`, format(s.latest_version, VERSION, 'version')],
    ['minimum_supported_version', updates, `${U}.minimumVersion`, format(s.minimum_supported_version, VERSION, 'version')],
    ['update_check_interval_minutes', updates, `${U}.checkInterval`, within(s.update_check_interval_minutes, 15, 1440)],
    ['release_notes', updates, `${U}.releaseNotes`, tooLong(s.release_notes, 4000)],
    ['poll_interval_seconds', behaviour, `${B}.pollInterval`, within(s.poll_interval_seconds, 5, 300)],
    ['poll_interval_realtime_seconds', behaviour, `${B}.pollIntervalRealtime`, within(s.poll_interval_realtime_seconds, 15, 900)],
  ]);
}

const LANGUAGES = ['en', 'fa', 'tr'] as const;

/** `shippedAndroid`: the site's own APK decides the Android version, which is not typed then. */
export function mobileProblems(s: MobileAppSettings, shippedAndroid = false): AppProblem[] {
  const ios = (tab: string) => ({ tab, platform: 'ios' as const });
  const android = (tab: string) => ({ tab, platform: 'android' as const });
  const I = 'admin.mobileApp.identity';
  const P = 'admin.mobileApp.promotions';
  const AI = 'admin.mobileApp.android.identity';
  const AR = 'admin.mobileApp.android.release';
  const link = (slot: 'ads_banner' | 'ads_fullscreen', key: string) =>
    wrong(!isValidUrl(((s[slot] ?? {}) as Record<string, string | undefined>)[key]), 'https_address');
  const pace = (key: keyof typeof PACING_MAX, fallback: number) => within(s[key] ?? fallback, 0, PACING_MAX[key]);
  return problemsOf([
    ['display_name', ios('identity'), `${I}.displayName`, s.display_name.trim() ? tooLong(s.display_name, 30) : { code: 'required' }],
    ['bundle_id', ios('identity'), `${I}.bundleId`, needed(s.bundle_id, /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/)],
    ['apple_team_id', ios('identity'), `${I}.teamId`, format(s.apple_team_id, /^[A-Z0-9]{10}$/)],
    ['support_url', { tab: 'identity' }, `${I}.supportUrl`, https(s.support_url)],
    ['marketing_url', ios('identity'), `${I}.marketingUrl`, https(s.marketing_url)],
    ['privacy_policy_url', { tab: 'identity' }, `${I}.privacyPolicyUrl`, https(s.privacy_policy_url)],
    ['terms_url', ios('identity'), `${I}.termsUrl`, https(s.terms_url)],
    ['marketing_version', ios('build'), 'admin.mobileApp.build.version', needed(s.marketing_version, /^\d+(\.\d+){0,2}$/, 'version')],
    ['url_scheme', ios('build'), 'admin.mobileApp.build.urlScheme', format(s.url_scheme, /^[a-z][a-z0-9+.-]*$/i)],
    ['ios_app_support_url', ios('inApp'), 'admin.mobileApp.iosInApp.supportUrl', wrong(supportLinkInvalid(s.ios_app_support_url), 'support_link')],
    ['ios_app_website_url', ios('inApp'), 'admin.mobileApp.iosInApp.websiteUrl', https(s.ios_app_website_url)],
    ['account_deletion_url', ios('review'), 'admin.mobileApp.review.accountDeletionUrl', https(s.account_deletion_url)],
    ...(['ads_banner', 'ads_fullscreen'] as const).flatMap((slot): Rule[] => [
      [`${slot}.cta_url`, { tab: 'promotions' }, `${P}.ctaUrl`, link(slot, 'cta_url')],
      [`${slot}.image_url`, { tab: 'promotions' }, `${P}.imageUrl`, link(slot, 'image_url')],
    ]),
    ['ads_min_interval_minutes', { tab: 'promotions' }, `${P}.interval`, pace('ads_min_interval_minutes', 360)],
    ['ads_max_per_day', { tab: 'promotions' }, `${P}.perDay`, pace('ads_max_per_day', 3)],
    ['ads_start_after_launches', { tab: 'promotions' }, `${P}.afterLaunches`, pace('ads_start_after_launches', 2)],
    ['android_package_name', android('identity'), `${AI}.packageName`, needed(s.android_package_name, /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/)],
    ['android_play_store_url', android('identity'), `${AI}.playStoreUrl`, https(s.android_play_store_url)],
    ['android_firebase_app_id', android('identity'), `${AI}.firebaseAppId`, format(s.android_firebase_app_id, FIREBASE_ANDROID_APP_ID)],
    ['android_firebase_api_key', android('identity'), `${AI}.firebaseApiKey`, format(s.android_firebase_api_key, FIREBASE_API_KEY)],
    ['android_firebase_project_id', android('identity'), `${AI}.firebaseProjectId`, format(s.android_firebase_project_id, FIREBASE_PROJECT_ID)],
    ['android_firebase_sender_id', android('identity'), `${AI}.firebaseSenderId`,
      format(s.android_firebase_sender_id, FIREBASE_SENDER_ID) || wrong(!firebaseProjectsMatch(s), 'invalid')],
    ['android_version_name', android('release'), `${AR}.versionName`,
      !shippedAndroid && needed(s.android_version_name, /^\d+(\.\d+){0,3}([-+][0-9A-Za-z.]+)?$/, 'version')],
    ['android_min_sdk', android('release'), `${AR}.minSdk`,
      within(s.android_min_sdk, 21, 99) || (s.android_min_sdk > s.android_target_sdk && { code: 'too_big', limit: s.android_target_sdk })],
    ['android_target_sdk', android('release'), `${AR}.targetSdk`, within(s.android_target_sdk, 21, 99)],
    ...LANGUAGES.map((language): Rule => [`android_release_notes.${language}`, android('release'),
      `${AR}.notes_${language}`, tooLong(s.android_release_notes?.[language], 500)]),
    ['android_maintenance_until', android('inApp'), 'admin.mobileApp.android.inApp.maintenanceUntil', wrong(!isValidDateOrEmpty(s.android_maintenance_until), 'invalid')],
    ...LANGUAGES.map((language): Rule => [`android_maintenance_message.${language}`, android('inApp'),
      `admin.mobileApp.android.inApp.languages.${language}`, tooLong(s.android_maintenance_message?.[language], 500)]),
  ]);
}

/** Those a save would send: a value stored before a rule existed does not hold back the rest of the page. */
export const blockingProblems = (problems: AppProblem[], changes: object) =>
  problems.filter(({ field }) => field.split('.')[0] in changes);

/** The words of a field (nothing when it may be saved), for its `invalid`. */
export function useProblemWords(problems: AppProblem[]) {
  const { t } = useTranslation();
  return (field: string): string | undefined => {
    const found = problems.find((one) => one.field === field);
    return found && fieldProblemText(t, found);
  };
}
