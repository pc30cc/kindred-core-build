/**
 * How our plugins say no, each in its package's own shape: WordPress's
 * WP_Error, the addon's `ok: false`, the extension's word beside the `_meta`
 * that all its answers carry. A refusal in any other shape is somebody
 * else's.
 */
type Refusal = (status: number, word: string) => unknown;

export const refusalOf: Record<'woocommerce' | 'whmcs' | 'opencart', Refusal> = {
  woocommerce: (status, word) => ({ code: word, message: 'Refused', data: { status } }),
  whmcs: (_status, word) => ({ ok: false, error: word }),
  opencart: (_status, word) => ({ error: word, _meta: { connector_version: '1.1.3' } }),
};
