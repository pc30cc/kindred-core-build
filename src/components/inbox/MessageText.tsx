/** The text of a message, its web addresses as links (messageLinks.ts). */
import { Fragment } from 'react';
import { messageParts } from './messageLinks';

export function MessageText({ text }: { text: string }) {
  return (
    <>
      {messageParts(text).map((part, index) => (typeof part === 'string'
        ? <Fragment key={index}>{part}</Fragment>
        : (
          <a
            key={index}
            href={part.href}
            title={part.href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            dir="ltr"
            className="break-all underline underline-offset-2 hover:opacity-80"
          >
            {part.label}
          </a>
        )))}
    </>
  );
}
