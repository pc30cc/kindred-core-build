import { Users } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Colleagues wrote and it is not read yet: the mark of its own on the Inbox's
 * menu entry, beside the number of waiting chats and never part of it.
 */
export function TeamNewsMark({ label, className }: { label: string; className?: string }) {
  return (
    <span
      data-team-news
      role="img"
      aria-label={label}
      title={label}
      className={cn('inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-success/15 text-success', className)}
    >
      <Users className="h-3 w-3" strokeWidth={2.5} />
    </span>
  );
}
