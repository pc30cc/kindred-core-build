/**
 * What PUT /api/admin/mobile-app/settings takes for the links and bounded
 * numbers of these tabs (settingsSchema, server/routes/adminMobileApp.ts):
 * the tabs save as one, so a value it would refuse is marked where it is
 * typed. An empty link clears it.
 */
const isEmpty = (value: string | null | undefined) => !(value ?? '').trim();

/** A link the server refuses: not empty, and not https. */
export const httpsInvalid = (value: string | null | undefined) =>
  !isEmpty(value) && !/^https:\/\//i.test((value ?? '').trim());

/** The in-app support link may also be an e-mail or a phone number. */
export const supportLinkInvalid = (value: string | null | undefined) =>
  !isEmpty(value) && !/^(https:\/\/|mailto:|tel:)\S+$/i.test((value ?? '').trim());

/** The pacing of promotions: whole numbers from 0 to these. */
export const PACING_MAX = {
  ads_min_interval_minutes: 10_080,
  ads_max_per_day: 20,
  ads_start_after_launches: 50,
} as const;

export const pacingInvalid = (value: number, key: keyof typeof PACING_MAX) =>
  !Number.isInteger(value) || value < 0 || value > PACING_MAX[key];
