import type { ReactNode } from 'react';

/**
 * A person's words in a list, on one line: in their own direction whatever
 * the panel's, so they are cut at their end and their marks stay in place.
 * `prefix` ("You:") is the panel's.
 */
export function PreviewWords({ prefix, children }: { prefix?: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0">
      {prefix && <span className="me-1 max-w-[50%] shrink-0 truncate">{`${prefix} `}</span>}
      <span dir="auto" data-latin-digits="" className="min-w-0 truncate">{children}</span>
    </span>
  );
}
