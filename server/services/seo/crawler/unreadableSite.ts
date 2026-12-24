/**
 * A crawl that read no page has nothing to report on: it ends as a failure
 * that says why the site could not be read, never as an audit with a score.
 * The panel words each category (`seo.empty.failedReason`).
 */
const CATEGORY: Record<string, string> = {
  dns_failure: 'dns_failure',
  timeout: 'timeout',
  robots_blocked: 'robots_blocked',
  blocked_host: 'blocked_target',
  redirect_external: 'redirect',
  redirect_blocked: 'redirect',
  too_many_redirects: 'redirect',
  unsupported_content_type: 'unreadable_page',
  page_too_large: 'unreadable_page',
  // It answered, with an empty page.
  fetch_failed: 'unreadable_page',
  max_pages: 'limit_exceeded',
  max_duration: 'limit_exceeded',
  max_total_bytes: 'limit_exceeded',
};

export class SiteUnreadableError extends Error {
  readonly category: string;
  /** Only a site that did not answer, or not well, may answer the next try. */
  readonly retryable: boolean;

  /** `reason`: a page's `fetch_error`, or the limit that left no room for a page. */
  constructor(reason: string) {
    super(`site_unreadable: ${reason}`);
    this.name = 'SiteUnreadableError';
    const status = Number(/^http_(\d{3})$/.exec(reason)?.[1]);
    this.category = status ? 'http_error' : CATEGORY[reason] ?? 'connection_failure';
    this.retryable = status
      ? status >= 500 || status === 408 || status === 429
      : ['dns_failure', 'timeout', 'connection_failure'].includes(this.category);
  }
}
