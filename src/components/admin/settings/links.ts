/** The links typed on the app pages, read as the server reads them (OPTIONAL_HTTPS, server/routes/adminDesktopApp.ts). */

/** "example.com/x" → "https://example.com/x", as the server does; other schemes are left for validation to refuse. */
export const normalizeUrl = (value: string | null | undefined) => {
  const v = (value ?? '').trim();
  if (!v) return null;
  return /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v.replace(/^\/+/, '')}`;
};

/** Empty, or an https address once normalized. */
export const isValidUrl = (value: string | null | undefined) => {
  const v = normalizeUrl(value);
  return !v || /^https:\/\/[^\s/?#]+\.[^\s]+$/i.test(v);
};
