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

/**
 * A translated sentence whose `latin` values (model ids, fingerprints,
 * provider ids, errors) stay Latin: each is put in its own <Latin> node, so
 * the Persian-digit pass leaves "gpt-5.4-nano" as written.
 */
export function TLatin({ text, values }: { text: (vars: Record<string, string>) => string; values: Record<string, string> }) {
  const marks = Object.fromEntries(Object.keys(values).map((k, i) => [k, `\u0001${i}\u0001`]));
  const parts = text(marks).split('\u0001');
  const keys = Object.keys(values);
  return (
    <>
      {parts.map((part, i) => (i % 2 === 1 && keys[Number(part)] !== undefined
        ? <Latin key={i} className="font-sans">{values[keys[Number(part)]]}</Latin>
        : part))}
    </>
  );
}
