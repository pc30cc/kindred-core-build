import { ONBOARDING_FLAG_KEY } from './onboarding.js';

/**
 * The platform flags the code reads: the only ones Super Admin → Feature
 * flags shows and the dashboard counts. A row of `feature_flags` nobody reads
 * keeps its place in the table and is not offered as a switch. A new flag is
 * added here with its reader, and gets its name and description in
 * src/i18n/adminPages/lookSettings.ts.
 */
export const PLATFORM_FLAG_KEYS = [ONBOARDING_FLAG_KEY] as const;
