/**
 * On an install whose panel and widget call the API through this nginx (an
 * empty apiBaseUrl), it lets through every body the backend takes: its own
 * limit is 1 MB when none is set, below a photo or a voice message.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PANEL_JSON_BODY_LIMIT, WIDGET_ATTACHMENT_UPLOAD_BODY_LIMIT } from '../../../server/middleware/bodyParsers';

/** `50m` (nginx) and `50mb` (body-parser) are both 1024-based. */
const megabytes = (size: string | undefined) => Number(/^(\d+)mb?$/.exec(size ?? '')?.[1] ?? 1);

function apiBodyLimit(file: string): number {
  const location = /location \/api\/ \{([\s\S]*?)\n\s*\}/.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
  expect(location).toContain('proxy_pass');
  return megabytes(/^\s*client_max_body_size\s+(\S+);/m.exec(location)?.[1]);
}

describe.each(['nginx.conf.template', 'SELF_HOST_GUIDE.md'])('%s: /api/', (file) => {
  it('takes the largest body of the backend', () => {
    expect(apiBodyLimit(file)).toBe(megabytes(PANEL_JSON_BODY_LIMIT));
    expect(apiBodyLimit(file)).toBeGreaterThanOrEqual(megabytes(WIDGET_ATTACHMENT_UPLOAD_BODY_LIMIT));
  });
});
