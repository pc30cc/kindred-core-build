/** The text of a message, its web addresses as links (messageLinks.ts). */
import { Fragment, useMemo } from 'react';
import { messageParts } from './messageLinks';

const SHOWN = 60;

/** A long address without its end, but never without the end of its host. */
function short(label: string): string {
  const start = Array.from(label).slice(0, Math.max(SHOWN, label.split('/', 1)[0].length)).join('');
  return start.length < label.length ? `${start}…` : label;
}

export function MessageText({ text }: { text: string }) {
  const parts = useMemo(() => messageParts(text), [text]);
  return (
    <>
      {parts.map((part, index) => (typeof part === 'string'
        ? <Fragment key={index}>{part}</Fragment>
        : (
          <a
            key={index}
            href={part.href}
            title={part.label}
            target="_blank"
            rel="noopener noreferrer nofollow"
            dir="ltr"
            className="break-all underline underline-offset-2 hover:opacity-80"
          >
            {short(part.label)}
          </a>
        )))}
    </>
  );
}
