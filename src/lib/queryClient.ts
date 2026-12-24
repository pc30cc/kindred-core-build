/**
 * The panel's one query client.
 *
 * Reads wait for the network on their own. A save does not: the library's
 * default holds it back while the browser says it is offline, without a word,
 * and sends it later beside whatever was saved since. Here it is tried at
 * once and fails like any other request, so the page says so and keeps what
 * was written.
 */
import { QueryClient } from '@tanstack/react-query';
import { shouldRetryQuery } from '@/lib/queryRetry';

export function createPanelQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: shouldRetryQuery },
      mutations: { networkMode: 'always' },
    },
  });
}
