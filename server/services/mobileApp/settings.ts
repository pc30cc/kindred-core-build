/**
 * NATIVE APP (iOS) PLATFORM SETTINGS.
 *
 * The edition's `mobile_app_settings` row (one per edition, migration 257;
 * server/services/editionSettings.ts) is the one source of truth for the
 * native shell's identity, build, capabilities, privacy strings and App Store
 * metadata. It is read by Super Admin → Mobile App
 * (server/routes/adminMobileApp.ts) and the public config the apps fetch.
 *
 * Each edition's apps are their own: WebYar's in Iran (MOBILE_APP_DEFAULTS,
 * as they always were), RESPOK's abroad (com.respok.app, shared/
 * nativeAppBrands.ts), and the International edition is never served a value
 * that names WebYar (mobileSettingsForEdition).
 *
 * Nothing about the WEB build reads this row — a deployment that never ships
 * a native app is unaffected by every value here.
 *
 * Never throws: a missing row, a read failure or an edition that cannot be
 * told resolves to the edition's defaults.
 */
import type { ServerConfig } from '../../config.js';
import type { Edition } from '../../../shared/edition.js';
import { NATIVE_APP_BRANDS, pointsAtWebyar } from '../../../shared/nativeAppBrands.js';
import { getPlatformEditionOrNull } from '../platformRegion.js';
import { EDITION_SETTINGS_RETRY_MS, editionSettingsRow } from '../editionSettings.js';
import { readShippedAndroidRelease, withShippedVersion } from './androidRelease.js';

/** The languages the Android app is written in. */
export const ANDROID_LANGUAGES = ['fa', 'en', 'tr'] as const;
export type AndroidLanguage = (typeof ANDROID_LANGUAGES)[number];
export type AndroidMaintenanceMessage = Partial<Record<AndroidLanguage, string>>;

export interface MobileAppSettings {
  app_name: string;
  display_name: string;
  bundle_id: string;
  apple_team_id: string | null;
  apple_team_name: string | null;
  apple_app_id: string | null;
  app_sku: string | null;
  primary_language: string;

  marketing_version: string;
  build_number: number;
  minimum_os_version: string;
  device_family: 'iphone' | 'universal';
  orientations: string[];
  requires_full_screen: boolean;
  supports_dark_mode: boolean;
  url_scheme: string | null;
  associated_domains: string[];
  build_configuration: string;
  automatic_signing: boolean;
  provisioning_profile: string | null;

  cap_push_notifications: boolean;
  cap_background_remote_notifications: boolean;
  cap_background_fetch: boolean;
  cap_associated_domains: boolean;
  cap_app_groups: boolean;
  app_group_id: string | null;
  cap_keychain_sharing: boolean;
  cap_sign_in_with_apple: boolean;
  cap_camera: boolean;
  cap_microphone: boolean;
  cap_photo_library: boolean;
  cap_location: boolean;
  cap_face_id: boolean;

  usage_camera: string;
  usage_microphone: string;
  usage_photo_library: string;
  usage_photo_library_add: string | null;
  usage_location: string | null;
  usage_face_id: string | null;
  usage_tracking: string | null;

  att_enabled: boolean;
  collects_data: boolean;
  uses_idfa: boolean;
  third_party_sdks: string[];
  privacy_manifest: Record<string, unknown>;
  data_collection: Record<string, unknown>;

  privacy_policy_url: string | null;
  terms_url: string | null;
  support_url: string | null;
  marketing_url: string | null;
  copyright: string | null;
  primary_category: string;
  secondary_category: string | null;
  age_rating: string;
  contains_third_party_content: boolean;

  // ─── In-app promotions (iOS) ───
  //
  // First-party only. The platform writes the creative; nothing is fetched
  // from an ad network, no identifier leaves the device and no impression is
  // reported anywhere — which is what keeps this outside App Tracking
  // Transparency entirely (guideline 5.1.2 and the ATT rules) rather than
  // relying on a prompt nobody accepts.
  //
  // WHICH workspaces see a promotion is a plan decision, not a platform one:
  // `mobile_promo_banner` and `mobile_promo_fullscreen` in the capability
  // registry. This row only decides whether the feature exists at all and
  // what it says.
  ads_enabled: boolean;
  /// `{ cta_url, image_url, text: { en|fa|tr: { title, body, cta_label } } }`
  ads_banner: Record<string, unknown>;
  ads_fullscreen: Record<string, unknown>;
  /// Never twice inside this many minutes, and never more than this in a day.
  ads_min_interval_minutes: number;
  ads_max_per_day: number;
  /// Not on a first run. An app that opens onto a full-screen promotion is
  /// both a bad first impression and the sort of thing review pushes back on.
  ads_start_after_launches: number;
  /// A promotion whose button leaves the app for somewhere a subscription can
  /// be bought needs Apple's External Purchase Link Entitlement (3.1.1 and
  /// 3.1.3). Until a human says that is in order, the server serves the
  /// creative without its link rather than trusting the URL.
  ads_external_link_acknowledged: boolean;

  review_contact_name: string | null;
  review_contact_email: string | null;
  review_contact_phone: string | null;
  review_notes: string | null;
  demo_account_required: boolean;
  demo_account_username: string | null;
  demo_account_notes: string | null;
  account_deletion_supported: boolean;
  account_deletion_url: string | null;

  uses_encryption: boolean;
  encryption_exempt: boolean;
  encryption_notes: string | null;

  release_type: 'manual' | 'automatic' | 'scheduled';
  phased_release: boolean;
  testflight_group: string | null;
  release_notes: string | null;

  // ─── Android (migration 223) ───
  //
  // Identity and release are the Play Console record — what is listed and
  // what is shipping. Nothing reads them at runtime.
  android_package_name: string;
  android_app_name: string;
  android_play_store_url: string | null;
  android_version_name: string;
  android_version_code: number;
  android_min_sdk: number;
  android_target_sdk: number;
  android_release_track: 'internal' | 'closed' | 'open' | 'production';
  android_rollout_percent: number;
  /// Play's "What's new", per language: `{ en, fa, tr }`.
  android_release_notes: Record<string, string>;

  // The in-app switches: served to the installed app by
  // GET /api/mobile-app/config and applied without a new build.
  android_app_show_storage: boolean;
  android_app_show_security: boolean;
  android_app_show_notification_settings: boolean;
  android_app_allow_wallpaper_colors: boolean;
  android_app_profile_name_editable: boolean;
  android_app_profile_phone_editable: boolean;
  android_app_profile_photo_editable: boolean;
  // Tabs. A switch only takes a tab away: the workspace's plan still decides
  // whether it has the tab at all.
  android_app_show_visitors: boolean;
  android_app_show_web_analytics: boolean;
  // Settings → Online support: the chat with the platform's support team,
  // offered while Core settings → Support has it on.
  android_app_show_support: boolean;
  // Firebase's client identifiers for the Android package — the four values
  // of its google-services.json. Served to the app, which starts Firebase
  // with them for push. Not credentials: the server's FCM service account
  // stays in the environment.
  android_firebase_app_id: string | null;
  android_firebase_api_key: string | null;
  android_firebase_project_id: string | null;
  android_firebase_sender_id: string | null;
  // What the app needs before anyone signs in — served publicly by
  // GET /api/mobile-app/public-config (migration 237). The language it opens
  // in until the operator picks one, and a maintenance notice that, while
  // on, keeps everyone out of the app.
  android_default_language: AndroidLanguage;
  android_maintenance_enabled: boolean;
  /// The notice per language: `{ fa, en, tr }`. A missing one falls back to the app's own wording.
  android_maintenance_message: AndroidMaintenanceMessage;
  /// Past this the notice is over by itself. Null keeps it until switched off.
  android_maintenance_until: string | null;
  // The iOS app's tabs, read by GET /api/mobile-app/config?platform=ios.
  // Like Android's, a switch only takes a tab away.
  ios_app_show_contacts: boolean;
  ios_app_show_visitors: boolean;
  ios_app_show_web_analytics: boolean;
  // The Inbox's AI and Colleagues tabs.
  ios_app_show_ai_queue: boolean;
  ios_app_show_colleagues: boolean;
  // Settings → Storage, as android_app_show_storage is on Android.
  ios_app_show_storage: boolean;
  // Settings → Online support, as android_app_show_support is on Android.
  ios_app_show_support: boolean;
  // Where Settings → About → Support opens. Empty falls back to support_url.
  ios_app_support_url: string | null;
  // Settings → About → Website: where it opens (https), and what it is
  // called in each language. Empty falls back to the platform's public site
  // and to the app's own word for "Website" (migration 246).
  ios_app_website_url: string | null;
  ios_app_website_label: AndroidMaintenanceMessage;
  // The language the iOS app opens in until the operator picks one on the
  // phone, read before sign-in from GET /api/mobile-app/public-config
  // (migration 247), as android_default_language is on Android.
  ios_default_language: AndroidLanguage;

  checklist: Record<string, { done: boolean; at?: string; by?: string }>;
  updated_at?: string | null;
}

/** The privacy strings the apps ship with, worded for one brand. */
function usageStrings(name: string): Pick<MobileAppSettings, 'usage_camera' | 'usage_microphone' | 'usage_photo_library'> {
  return {
    usage_camera: `${name} needs camera access so you can capture and send photos or videos in a conversation.`,
    usage_microphone: `${name} needs microphone access so you can record and send voice messages to your customers.`,
    usage_photo_library: `${name} needs photo library access so you can send images and videos in a conversation.`,
  };
}

/**
 * The Iranian edition's defaults (WebYar's apps): exactly the values it always
 * had, which are also the table's column defaults (migrations 195–247). The
 * bundle id stays the one it always was here (the Capacitor app's
 * `com.webyar.app`; the native app is NATIVE_APP_BRANDS.iran.iosBundleId),
 * so the Iranian edition shows and saves what it always did.
 */
export const MOBILE_APP_DEFAULTS: MobileAppSettings = {
  app_name: NATIVE_APP_BRANDS.iran.name,
  display_name: NATIVE_APP_BRANDS.iran.name,
  bundle_id: 'com.webyar.app',
  apple_team_id: null,
  apple_team_name: null,
  apple_app_id: null,
  app_sku: null,
  primary_language: 'en',

  marketing_version: '1.0.0',
  build_number: 1,
  minimum_os_version: '14.0',
  device_family: 'iphone',
  orientations: ['portrait'],
  requires_full_screen: false,
  supports_dark_mode: true,
  url_scheme: null,
  associated_domains: [],
  build_configuration: 'Release',
  automatic_signing: true,
  provisioning_profile: null,

  cap_push_notifications: true,
  cap_background_remote_notifications: true,
  cap_background_fetch: false,
  cap_associated_domains: false,
  cap_app_groups: false,
  app_group_id: null,
  cap_keychain_sharing: false,
  cap_sign_in_with_apple: false,
  cap_camera: true,
  cap_microphone: true,
  cap_photo_library: true,
  cap_location: false,
  cap_face_id: false,

  ...usageStrings(NATIVE_APP_BRANDS.iran.name),
  usage_photo_library_add: null,
  usage_location: null,
  usage_face_id: null,
  usage_tracking: null,

  att_enabled: false,
  collects_data: true,
  uses_idfa: false,
  third_party_sdks: ['Firebase Cloud Messaging'],
  privacy_manifest: {},
  data_collection: {},

  privacy_policy_url: null,
  terms_url: null,
  support_url: null,
  marketing_url: null,
  copyright: null,
  primary_category: 'BUSINESS',
  secondary_category: null,
  age_rating: '4+',
  contains_third_party_content: false,

  ads_enabled: false,
  ads_banner: {},
  ads_fullscreen: {},
  ads_min_interval_minutes: 360,
  ads_max_per_day: 3,
  ads_start_after_launches: 2,
  ads_external_link_acknowledged: false,

  review_contact_name: null,
  review_contact_email: null,
  review_contact_phone: null,
  review_notes: null,
  demo_account_required: true,
  demo_account_username: null,
  demo_account_notes: null,
  account_deletion_supported: true,
  account_deletion_url: null,

  uses_encryption: true,
  encryption_exempt: true,
  encryption_notes: null,

  release_type: 'manual',
  phased_release: true,
  testflight_group: null,
  release_notes: null,

  android_package_name: NATIVE_APP_BRANDS.iran.androidPackage,
  android_app_name: NATIVE_APP_BRANDS.iran.name,
  android_play_store_url: null,
  android_version_name: '1.0.0',
  android_version_code: 1,
  android_min_sdk: 24,
  android_target_sdk: 37,
  android_release_track: 'internal',
  android_rollout_percent: 100,
  android_release_notes: {},

  android_app_show_storage: true,
  android_app_show_security: true,
  android_app_show_notification_settings: true,
  android_app_allow_wallpaper_colors: true,
  android_app_profile_name_editable: false,
  android_app_profile_phone_editable: false,
  android_app_profile_photo_editable: true,
  android_app_show_visitors: true,
  android_app_show_web_analytics: true,
  android_app_show_support: true,
  android_firebase_app_id: null,
  android_firebase_api_key: null,
  android_firebase_project_id: null,
  android_firebase_sender_id: null,
  android_default_language: 'fa',
  android_maintenance_enabled: false,
  android_maintenance_message: {},
  android_maintenance_until: null,
  ios_app_show_contacts: true,
  ios_app_show_visitors: true,
  ios_app_show_web_analytics: true,
  ios_app_show_ai_queue: true,
  ios_app_show_colleagues: true,
  ios_app_show_storage: true,
  ios_app_show_support: true,
  ios_app_support_url: null,
  ios_app_website_url: null,
  ios_app_website_label: {},
  // English, which is what the iOS build fell back to before this setting.
  ios_default_language: 'en',

  checklist: {},
  updated_at: null,
};

/**
 * The International edition's defaults (RESPOK's apps): RESPOK's name, iOS
 * bundle id, Android package and privacy strings, and English as the
 * language the Android app opens in (WebYar's opens in Persian); everything
 * else as in Iran, none of which names WebYar.
 */
export const MOBILE_APP_INTERNATIONAL_DEFAULTS: MobileAppSettings = {
  ...MOBILE_APP_DEFAULTS,
  app_name: NATIVE_APP_BRANDS.international.name,
  display_name: NATIVE_APP_BRANDS.international.name,
  bundle_id: NATIVE_APP_BRANDS.international.iosBundleId,
  ...usageStrings(NATIVE_APP_BRANDS.international.name),
  android_package_name: NATIVE_APP_BRANDS.international.androidPackage,
  android_app_name: NATIVE_APP_BRANDS.international.name,
  android_default_language: 'en',
  ios_default_language: 'en',
};

/** What an edition that has no row yet is served: WebYar's apps in Iran (and when unknown), RESPOK's abroad. */
export function mobileAppDefaults(edition: Edition | null): MobileAppSettings {
  return edition === 'international' ? MOBILE_APP_INTERNATIONAL_DEFAULTS : MOBILE_APP_DEFAULTS;
}

/**
 * What an edition's first row is created with, under the saved patch. The
 * table's column defaults are WebYar's (migrations 195, 224, 231, 237), so
 * RESPOK's row is created with every one of its defaults written out; the
 * Iranian edition's with nothing extra, exactly as before.
 */
export function mobileInsertDefaults(edition: Edition): Partial<MobileAppSettings> {
  if (edition !== 'international') return {};
  const { updated_at: _updatedAt, ...defaults } = MOBILE_APP_INTERNATIONAL_DEFAULTS;
  return defaults;
}

/**
 * The account Apple's App Review signs in with (migration 248). It is one real
 * account per database, in either edition, so the App Store record keeps it
 * (docs/operations/EDITIONS.md lists it among the names of real things).
 */
export const APP_REVIEW_ACCOUNT_EMAIL = 'apple@webyar.ai';

/**
 * What the International edition's scrub may touch: words, names and links
 * that people read or open (the apps, App Store and Play listings, App
 * Review). Never an identifier the apps or the stores work by — the bundle id,
 * the package, the URL scheme, associated domains, the app group, Firebase's
 * client ids, team and app ids, the provisioning profile: rewriting one of
 * those would break sign-in links, pushes or the build, not rebrand anything.
 * The push policy's channel id and category ids are not here either.
 */
const MOBILE_PEOPLE_TEXT_KEYS = [
  // Names (a required one becomes RESPOK's).
  'app_name', 'display_name', 'android_app_name', 'apple_team_name', 'app_sku',
  // Privacy strings iOS shows when it asks for a permission.
  'usage_camera', 'usage_microphone', 'usage_photo_library', 'usage_photo_library_add',
  'usage_location', 'usage_face_id', 'usage_tracking',
  // Links people open.
  'privacy_policy_url', 'terms_url', 'support_url', 'marketing_url', 'account_deletion_url',
  'android_play_store_url', 'ios_app_support_url', 'ios_app_website_url',
  // Notes and contacts on the store records.
  'copyright', 'release_notes', 'review_contact_name', 'review_contact_email', 'review_contact_phone',
  'review_notes', 'demo_account_username', 'demo_account_notes', 'encryption_notes',
] as const satisfies readonly (keyof MobileAppSettings)[];
/** Language maps (`{ fa, en, tr }`): a language whose text names WebYar is dropped. */
const MOBILE_LANGUAGE_MAP_KEYS = ['android_release_notes', 'android_maintenance_message', 'ios_app_website_label'] as const;
/** In-app promotions: a creative that names WebYar anywhere (link, image, text) is not served at all. */
const MOBILE_CREATIVE_KEYS = ['ads_banner', 'ads_fullscreen'] as const;

/**
 * The settings as this edition's apps may use them (see desktopSettingsForEdition).
 * The Iranian edition (or an unknown one) gets them untouched. In the
 * International edition RESPOK's apps and store records are shown nothing of
 * WebYar's: a name, privacy string, link or note that names or points at
 * WebYar (shared/nativeAppBrands.ts pointsAtWebyar — a database cloned from
 * WebYar's) is replaced by RESPOK's default for it (the names and the
 * required privacy strings) or cleared; a language map keeps its other
 * languages, and a promotion naming WebYar is dropped whole. Identifiers are
 * never rewritten (MOBILE_PEOPLE_TEXT_KEYS). The row itself keeps its value
 * until that field is saved: the Super Admin page sends only what was changed.
 */
export function mobileSettingsForEdition(s: MobileAppSettings, edition: Edition | null): MobileAppSettings {
  if (edition !== 'international') return s;
  const defaults = MOBILE_APP_INTERNATIONAL_DEFAULTS as unknown as Record<string, unknown>;
  const out = { ...s } as unknown as Record<string, unknown>;
  for (const key of MOBILE_PEOPLE_TEXT_KEYS) {
    const value = out[key];
    if (typeof value !== 'string') continue;
    // The App Review account is one real account in either edition (migration 248).
    if (key === 'demo_account_username' && value.trim().toLowerCase() === APP_REVIEW_ACCOUNT_EMAIL) continue;
    if (pointsAtWebyar(value)) out[key] = defaults[key] ?? null;
  }
  for (const key of MOBILE_LANGUAGE_MAP_KEYS) {
    const map = out[key];
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      out[key] = Object.fromEntries(Object.entries(map).filter(([, text]) => !pointsAtWebyar(text)));
    }
  }
  for (const key of MOBILE_CREATIVE_KEYS) {
    if (pointsAtWebyar(JSON.stringify(out[key] ?? {}))) out[key] = {};
  }
  return out as unknown as MobileAppSettings;
}

const CACHE_TTL_MS = 30_000;
/** Memoized per edition: a switch of edition reads that edition's row at once. */
let cache: { edition: Edition | null; value: MobileAppSettings; ts: number } | null = null;

/** Test/route seam: drop the memoized row after a write. */
export function invalidateMobileAppSettingsCache(): void {
  cache = null;
}

export async function loadMobileAppSettings(config: ServerConfig): Promise<MobileAppSettings> {
  const edition = await getPlatformEditionOrNull(config);
  const now = Date.now();
  if (cache && cache.edition === edition && now - cache.ts < CACHE_TTL_MS) return cache.value;

  // While the edition cannot be told, neither can its row: the defaults.
  let value = mobileAppDefaults(edition);
  let ts = now;
  if (edition) {
    try {
      const { data, error } = await editionSettingsRow(config, 'mobile_app_settings', edition);
      if (error) throw new Error(error.message);
      if (data) value = mobileSettingsForEdition(normalize(data as Record<string, unknown>, edition), edition);
    } catch {
      // The row last read stays in force, and is read again soon. With none
      // read (a deployment without migration 195 yet) it is the defaults.
      if (cache && cache.edition === edition) value = cache.value;
      ts = now - CACHE_TTL_MS + EDITION_SETTINGS_RETRY_MS;
    }
    // The Android version is the one the website hands out, not a number typed.
    value = withShippedVersion(value, readShippedAndroidRelease(edition));
  }
  cache = { edition, value, ts };
  return value;
}

/** Only the known languages, trimmed; a blank or non-text value is dropped, not served as "". */
function maintenanceMessage(raw: unknown): AndroidMaintenanceMessage {
  const out: AndroidMaintenanceMessage = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const language of ANDROID_LANGUAGES) {
    const value = (raw as Record<string, unknown>)[language];
    if (typeof value === 'string' && value.trim()) out[language] = value.trim();
  }
  return out;
}

/**
 * Fills every missing field from the edition's defaults (DEFAULTS in Iran and
 * when not given) so callers never see undefined.
 */
export function normalize(row: Record<string, unknown>, edition: Edition | null = null): MobileAppSettings {
  const defaults = mobileAppDefaults(edition);
  const out = { ...defaults } as Record<string, unknown>;
  for (const key of Object.keys(defaults) as (keyof MobileAppSettings)[]) {
    const raw = row[key];
    if (raw === undefined || raw === null) continue;
    out[key] = raw;
  }
  out.orientations = Array.isArray(row.orientations)
    ? (row.orientations as string[])
    : defaults.orientations;
  out.associated_domains = Array.isArray(row.associated_domains)
    ? (row.associated_domains as string[])
    : [];
  out.third_party_sdks = Array.isArray(row.third_party_sdks)
    ? (row.third_party_sdks as string[])
    : defaults.third_party_sdks;
  out.build_number = Number(row.build_number ?? defaults.build_number) || 1;
  out.android_version_code = Number(row.android_version_code ?? defaults.android_version_code) || 1;
  out.android_release_notes =
    row.android_release_notes && typeof row.android_release_notes === 'object' && !Array.isArray(row.android_release_notes)
      ? (row.android_release_notes as Record<string, string>)
      : {};
  out.android_default_language = (ANDROID_LANGUAGES as readonly unknown[]).includes(row.android_default_language)
    ? row.android_default_language
    : defaults.android_default_language;
  out.android_maintenance_enabled = row.android_maintenance_enabled === true;
  out.android_maintenance_message = maintenanceMessage(row.android_maintenance_message);
  // The same shape: a few words per language, blanks dropped.
  out.ios_app_website_label = maintenanceMessage(row.ios_app_website_label);
  out.ios_default_language = (ANDROID_LANGUAGES as readonly unknown[]).includes(row.ios_default_language)
    ? row.ios_default_language
    : defaults.ios_default_language;
  out.android_maintenance_until =
    typeof row.android_maintenance_until === 'string' && !Number.isNaN(Date.parse(row.android_maintenance_until))
      ? row.android_maintenance_until
      : null;
  out.updated_at = (row.updated_at as string | null) ?? null;
  return out as unknown as MobileAppSettings;
}

/**
 * What the installed Android app is told about how to behave — the in-app
 * switches only, never the Play record or anything iOS. Keys are camelCase,
 * like every other payload the apps read.
 */
export interface AndroidAppConfig {
  platform: 'android';
  showStorage: boolean;
  showSecurity: boolean;
  showNotificationSettings: boolean;
  allowWallpaperColors: boolean;
  profileNameEditable: boolean;
  profilePhoneEditable: boolean;
  profilePhotoEditable: boolean;
  /** The Visitors tab — still only on plans with `visitor_tracking`. */
  showVisitors: boolean;
  /** The Website analytics tab — still only for owners and admins on plans with `web_analytics`. */
  showWebAnalytics: boolean;
  /** Settings → Online support — still only while support is on (docs/PLATFORM_SUPPORT.md). */
  showSupport: boolean;
  /**
   * Firebase's client identifiers, for push; null until all four are set.
   * The app keeps the last ones it was given and starts Firebase with them.
   */
  firebase: AndroidFirebaseClient | null;
  /** The language the app opens in until the operator picks one. */
  defaultLanguage: AndroidLanguage;
  /** While `enabled`, nobody can sign in and signed-in operators see the notice. */
  maintenance: AndroidMaintenance;
  /**
   * Where Settings → About → Support opens: the support link in Mobile App →
   * Android → Identity, else `null` — and then the app keeps using the
   * platform's own help centre.
   */
  supportUrl: string | null;
}

/**
 * The maintenance notice as the app applies it. `enabled` is already the
 * verdict — the switch is on and the end time, if any, has not passed — so
 * the app never has to compare clocks. `message` holds only the languages
 * that were written; the app uses its own wording for the rest.
 */
export interface AndroidMaintenance {
  enabled: boolean;
  message: AndroidMaintenanceMessage;
  until: string | null;
}

/** What the app reads before anyone signs in: GET /api/mobile-app/public-config?platform=android. */
export interface AndroidPublicConfig {
  platform: 'android';
  defaultLanguage: AndroidLanguage;
  maintenance: AndroidMaintenance;
}

/** The four values of the package's google-services.json that the app starts Firebase with. */
export interface AndroidFirebaseClient {
  appId: string;
  apiKey: string;
  projectId: string;
  senderId: string;
}

/** All four, or nothing: a partial set cannot start Firebase and would only fail on the phone. */
export function androidFirebaseClient(settings: MobileAppSettings): AndroidFirebaseClient | null {
  const appId = settings.android_firebase_app_id?.trim();
  const apiKey = settings.android_firebase_api_key?.trim();
  const projectId = settings.android_firebase_project_id?.trim();
  const senderId = settings.android_firebase_sender_id?.trim();
  if (!appId || !apiKey || !projectId || !senderId) return null;
  return { appId, apiKey, projectId, senderId };
}

/**
 * A notice whose end time has passed is over, even if nobody switched it off.
 * The end time goes out as UTC `…Z` whatever form Postgres returned, so the
 * app parses one format.
 */
export function androidMaintenance(settings: MobileAppSettings, now: Date = new Date()): AndroidMaintenance {
  const untilMs = settings.android_maintenance_until ? Date.parse(settings.android_maintenance_until) : Number.NaN;
  const until = Number.isNaN(untilMs) ? null : new Date(untilMs).toISOString();
  return {
    enabled: settings.android_maintenance_enabled === true && (until === null || untilMs > now.getTime()),
    message: maintenanceMessage(settings.android_maintenance_message),
    until,
  };
}

function androidLanguage(settings: MobileAppSettings): AndroidLanguage {
  return ANDROID_LANGUAGES.includes(settings.android_default_language)
    ? settings.android_default_language
    : MOBILE_APP_DEFAULTS.android_default_language;
}

/**
 * The part of the Android config the app needs before sign-in. Public:
 * nothing in it is secret, and a phone that cannot sign in still has to be
 * told why and in which language.
 */
export function toAndroidPublicConfig(settings: MobileAppSettings, now: Date = new Date()): AndroidPublicConfig {
  return {
    platform: 'android',
    defaultLanguage: androidLanguage(settings),
    maintenance: androidMaintenance(settings, now),
  };
}

/** What the iOS app reads before anyone signs in: GET /api/mobile-app/public-config?platform=ios. */
export interface IosPublicConfig {
  platform: 'ios';
  /** The language it opens in until the operator picks one on the phone. */
  defaultLanguage: AndroidLanguage;
  /**
   * The App Store record's own privacy policy and terms (Super Admin → Mobile
   * App → App Store record), linked from the sign-in screen and Settings →
   * About. Before sign-in, because the sign-in screen links them too.
   */
  privacyPolicyUrl: string | null;
  termsUrl: string | null;
}

/** The part of the iOS config the app needs before sign-in. Public: nothing in it is secret. */
export function toIosPublicConfig(settings: MobileAppSettings): IosPublicConfig {
  return {
    platform: 'ios',
    defaultLanguage: ANDROID_LANGUAGES.includes(settings.ios_default_language)
      ? settings.ios_default_language
      : MOBILE_APP_DEFAULTS.ios_default_language,
    privacyPolicyUrl: settings.privacy_policy_url || null,
    termsUrl: settings.terms_url || null,
  };
}

export function toAndroidAppConfig(settings: MobileAppSettings, now: Date = new Date()): AndroidAppConfig {
  return {
    platform: 'android',
    showStorage: settings.android_app_show_storage,
    showSecurity: settings.android_app_show_security,
    showNotificationSettings: settings.android_app_show_notification_settings,
    allowWallpaperColors: settings.android_app_allow_wallpaper_colors,
    profileNameEditable: settings.android_app_profile_name_editable,
    profilePhoneEditable: settings.android_app_profile_phone_editable,
    profilePhotoEditable: settings.android_app_profile_photo_editable,
    showVisitors: settings.android_app_show_visitors,
    showWebAnalytics: settings.android_app_show_web_analytics,
    showSupport: settings.android_app_show_support,
    firebase: androidFirebaseClient(settings),
    defaultLanguage: androidLanguage(settings),
    maintenance: androidMaintenance(settings, now),
    supportUrl: settings.support_url || null,
  };
}

/**
 * What the installed iOS app is told: which tabs it may show. As on Android,
 * the plan still decides whether a workspace has a tab at all.
 */
export interface IosAppConfig {
  platform: 'ios';
  /** The Contacts tab — still only on plans with `contacts`. */
  showContacts: boolean;
  /** The Visitors tab — still only on plans with `visitor_tracking`. */
  showVisitors: boolean;
  /** The Website analytics tab — still only for owners and admins on plans with `web_analytics`. */
  showWebAnalytics: boolean;
  /** The Inbox's AI tab and queue — still only where the plan and the AI agent allow it. */
  showAIQueue: boolean;
  /** The Inbox's Colleagues tab — still only on plans with `inbox_team_chat`. */
  showColleagues: boolean;
  /** Settings → Storage: the cache sizes and the button that clears them. */
  showStorage: boolean;
  /** Settings → Online support — still only while support is on (docs/PLATFORM_SUPPORT.md). */
  showSupport: boolean;
  /**
   * Where Settings → About → Support opens: the in-app link Super Admin set,
   * else the App Store support URL, else `null` — and then the app keeps
   * using the platform's own help centre.
   */
  supportUrl: string | null;
  /**
   * Where Settings → About → Website opens: the address Super Admin set, or
   * `null` — and then the app opens the platform's public site.
   */
  websiteUrl: string | null;
  /** What that row is called, by language; a language left out uses the app's own word. */
  websiteLabel: Partial<Record<AndroidLanguage, string>>;
}

export function toIosAppConfig(settings: MobileAppSettings): IosAppConfig {
  return {
    platform: 'ios',
    showContacts: settings.ios_app_show_contacts,
    showVisitors: settings.ios_app_show_visitors,
    showWebAnalytics: settings.ios_app_show_web_analytics,
    showAIQueue: settings.ios_app_show_ai_queue,
    showColleagues: settings.ios_app_show_colleagues,
    showStorage: settings.ios_app_show_storage,
    showSupport: settings.ios_app_show_support,
    supportUrl: settings.ios_app_support_url || settings.support_url || null,
    websiteUrl: settings.ios_app_website_url || null,
    websiteLabel: settings.ios_app_website_label ?? {},
  };
}
