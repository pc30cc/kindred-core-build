export { selfHostedAuthProvider } from './selfHosted/auth';
export { providerRegistry, PROVIDER_TYPE_KEYS } from './registry';
export type { ProviderTypeKey, ProviderTypeMap, ProviderHealth, RegisteredProvider } from './registry';
export { bootstrapProviders } from './bootstrap';
export {
  syncProvidersFromDB,
  setGlobalDefaultProvider,
  getGlobalDefaultProvider,
  getBillingGatewayConfig,
  removeGlobalDefaultProvider,
  getAllGlobalDefaults,
  testProviderConnection,
  getFallbackLog,
  logFallback,
} from './sync';
export {
  ProviderContextProvider,
  useProvider,
  useActiveProviderName,
  useRegisteredProviders,
  useProviderSummary,
  useAuthProvider,
  useDatabaseProvider,
  useRealtimeProvider,
  useAIProvider,
  useStorageProvider,
  useBillingProvider,
  useSmsProvider,
} from './ProviderContext';
