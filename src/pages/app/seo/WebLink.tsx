import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { cn } from '@/lib/utils';
import { isWebAddress } from '../../../../shared/platformFields';

/**
 * An address a crawl or the vendor gave us, opened in a new tab. Only a web
 * address is a link: anything else (a bare path, another scheme) stays text.
 */
export function WebLink({ href, icon, className, linkClassName, children, ...rest }: {
  href: string;
  /** The mark of a link that opens elsewhere. */
  icon?: boolean;
  className?: string;
  /** What only a link wears. */
  linkClassName?: string;
  children: ReactNode;
  dir?: 'ltr';
  'data-latin-digits'?: '';
}) {
  if (!isWebAddress(href)) return <span {...rest} className={className}>{children}</span>;
  return (
    <a {...rest} href={href} target="_blank" rel="noopener noreferrer" className={cn('hover:underline', className, linkClassName)}>
      {children}{icon && <ExternalLink className="h-3 w-3 shrink-0" />}
    </a>
  );
}
