/** Pieces shared by the four tabs of Super Admin → Providers → AI. */
import { cn } from '@/lib/utils';

/** A model id or vendor id: Latin, left to right, never turned into Persian digits. */
export function Latin({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span dir="ltr" data-latin-digits className={cn('font-mono', className)}>
      {children}
    </span>
  );
}
