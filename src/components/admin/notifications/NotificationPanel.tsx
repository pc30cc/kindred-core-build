/**
 * One titled section of Super Admin → Notifications, in the look of the rest
 * of Super Admin (AdminPanel), with the vertical rhythm its fields expect.
 */
import type { ElementType, ReactNode } from 'react';
import { AdminPanel, type TileTone } from '@/components/admin/AdminUi';

export function NotificationPanel({
  icon,
  heading,
  caption,
  action,
  tone,
  children,
}: {
  icon: ElementType;
  heading: string;
  caption?: string;
  action?: ReactNode;
  tone?: TileTone;
  children: ReactNode;
}) {
  return (
    <AdminPanel icon={icon} tone={tone} title={heading} description={caption} action={action}>
      <div className="space-y-5">{children}</div>
    </AdminPanel>
  );
}

/** A note under a section's title: neutral, or a warning that needs reading. */
export function NotificationNote({ tone = 'neutral', children }: { tone?: 'neutral' | 'warning' | 'danger'; children: ReactNode }) {
  const cls = tone === 'warning'
    ? 'border-warning/40 bg-warning/10 text-amber-700 dark:text-amber-400'
    : tone === 'danger'
      ? 'border-destructive/30 bg-destructive/10 text-destructive'
      : 'border-border bg-muted/50 text-muted-foreground';
  return <p className={`rounded-xl border p-3 text-xs leading-relaxed ${cls}`}>{children}</p>;
}
