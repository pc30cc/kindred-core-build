/**
 * A guide's sentence with its inline marks (guides/types.ts): `**name**` for
 * what is written on a screen, `` `code` `` for what is typed or copied, and
 * `[text](https://…)` for a page outside the panel. Anything else is plain
 * text; a mark that is not closed is shown as it is written.
 */
import { Fragment, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';

const MARK = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g;

export function GuideText({ children }: { children: string }) {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const match of children.matchAll(MARK)) {
    if (match.index > from) parts.push(children.slice(from, match.index));
    const [whole, name, code, text, href] = match;
    if (name) parts.push(<strong className="font-semibold text-foreground">{name}</strong>);
    else if (code) {
      // A short sample stays on one line; only a long address may be broken.
      const wrap = code.length > 28 ? 'break-all' : 'whitespace-nowrap';
      parts.push(
        <code dir="ltr" data-latin-digits className={`${wrap} rounded bg-muted box-decoration-clone px-1.5 py-0.5 font-mono text-[0.85em] text-foreground`}>
          {code}
        </code>,
      );
    } else {
      parts.push(
        <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
          {text}
          <ExternalLink className="ms-1 inline h-3 w-3 align-baseline" aria-hidden />
        </a>,
      );
    }
    from = match.index + whole.length;
  }
  if (from < children.length) parts.push(children.slice(from));
  return <>{parts.map((part, index) => <Fragment key={index}>{part}</Fragment>)}</>;
}

/** Short points under each other. */
export function GuideList({ items, className }: { items: readonly string[]; className?: string }) {
  return (
    <ul className={className ?? 'space-y-2 text-sm leading-relaxed text-muted-foreground'}>
      {items.map((item) => (
        <li key={item} className="flex gap-2.5">
          <span aria-hidden className="mt-[0.6em] h-1.5 w-1.5 shrink-0 rounded-full bg-primary/50" />
          <span className="min-w-0">
            <GuideText>{item}</GuideText>
          </span>
        </li>
      ))}
    </ul>
  );
}
