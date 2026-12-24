/**
 * What a workspace's own privacy-export storage needs before it can hold a
 * file, by provider (the names of the stored `config`). One rule for the form
 * that asks for it, the route that saves it (it is never made active without
 * them) and the resolver (one stored without them is not a storage: the
 * platform's is used). A region is not in it: S3 and its look-alikes have a
 * default, Bunny's is optional.
 */
export const PRIVACY_STORAGE_REQUIRED = {
  s3: ['bucket', 'access_key_id', 'secret_access_key'],
  cloudflare_r2: ['bucket', 'access_key_id', 'secret_access_key', 'endpoint'],
  minio: ['bucket', 'access_key_id', 'secret_access_key', 'endpoint'],
  do_spaces: ['bucket', 'access_key_id', 'secret_access_key', 'endpoint'],
  bunny_storage: ['storage_zone', 'api_key'],
} as const satisfies Record<string, readonly string[]>;

export type PrivacyStorageField = (typeof PRIVACY_STORAGE_REQUIRED)[keyof typeof PRIVACY_STORAGE_REQUIRED][number];

/** The required fields of `provider` that `has` does not find; none for a provider that is not a workspace's to choose. */
export function missingPrivacyStorageFields(provider: string, has: (field: PrivacyStorageField) => boolean): PrivacyStorageField[] {
  const required: readonly PrivacyStorageField[] = Object.prototype.hasOwnProperty.call(PRIVACY_STORAGE_REQUIRED, provider)
    ? PRIVACY_STORAGE_REQUIRED[provider as keyof typeof PRIVACY_STORAGE_REQUIRED]
    : [];
  return required.filter((field) => !has(field));
}
