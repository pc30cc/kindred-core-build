/**
 * What serves each provider type, for the Providers page and the dashboard:
 * the vendor saved on the server first. The browser's registry knows only the
 * built-in runtimes and never a real vendor, so it answers only for the types
 * that have one of their own (the database, the sign-in).
 */
import { useQuery } from '@tanstack/react-query';
import { adminFetch } from '@/hooks/useAdmin';
import { PROVIDER_TYPE_KEYS, useProviderSummary, type ProviderTypeKey } from '@/providers';
import { PROVIDER_SCHEMAS } from './schemas';

/** How far a provider type is set up: its own vendor, the built-in fallback, or nothing. */
export type ProviderTypeState = 'configured' | 'fallback' | 'none';

export const PROVIDER_STATES_KEY = ['admin-provider-states'] as const;

type Summary = ReturnType<typeof useProviderSummary>;

/**
 * The registry's placeholders do nothing: they are no provider. For the mail
 * and the realtime its `self-hosted` entry only stands for "the server does
 * it", so the server's answer alone says whether one is set.
 */
const real = (type: ProviderTypeKey, name: string | null | undefined): string | null => (
  !name || name === 'stub' || (name === 'self-hosted' && (type === 'email' || type === 'realtime')) ? null : name
);

export function providerTypeState(
  type: ProviderTypeKey, saved: Record<string, string>, summary: Partial<Summary>,
): { state: ProviderTypeState; serving: string | null } {
  if (saved[type]) return { state: 'configured', serving: saved[type] };
  const active = real(type, summary[type]?.active);
  if (active) return { state: 'configured', serving: active };
  const effective = real(type, summary[type]?.effective);
  // A memory cache nothing reads serves nobody.
  if (!effective || PROVIDER_SCHEMAS[type]?.notInUse) return { state: 'none', serving: null };
  return { state: 'fallback', serving: effective };
}

/** The names the server gives: the saved vendors, and the database it runs on. */
export function useSavedProviders(enabled = true) {
  return useQuery({
    queryKey: PROVIDER_STATES_KEY,
    enabled,
    queryFn: async () => (await adminFetch<{ saved: Record<string, string> }>('/api/admin/management/provider-states')).saved,
  });
}

export function useProviderStates() {
  const summary = useProviderSummary();
  const query = useSavedProviders();
  const saved = query.data;
  /** Null until the saved settings were read: "not set" would not be true before. */
  const stateOf = (type: ProviderTypeKey) => (saved ? providerTypeState(type, saved, summary) : null);
  // The types a vendor can be chosen for, or that run on one of their own.
  const types = PROVIDER_TYPE_KEYS.filter((type) => !PROVIDER_SCHEMAS[type]?.notInUse || real(type, summary[type]?.active));
  const configured = saved ? types.filter((type) => stateOf(type)?.state === 'configured').length : null;
  return { query, stateOf, configured, total: types.length };
}
