/** Our plugin for the shop's site, as a plain link to the file this build offers. */
import type { ReactNode } from 'react';
import { Download } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { TLatin } from '@/features/aiModels/shared';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';

export function DownloadLink({ path, children, ...look }: { path: string; children: ReactNode } & Pick<ButtonProps, 'size' | 'variant'>) {
  return (
    // Its words go onto a second line where they would run off a small phone.
    <Button asChild {...look} className={cn('h-auto max-w-full whitespace-normal py-2 text-start', look.size === 'sm' ? 'min-h-9' : 'min-h-10')}>
      <a href={path} download>
        <Download aria-hidden />
        <span className="min-w-0">{children}</span>
      </a>
    </Button>
  );
}

/** The download step of the set-up: the file, and which version it is. */
export function PackageDownload({ path, version, children }: { path: string; version?: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <DownloadLink path={path}>{children}</DownloadLink>
      {version && (
        <span className="text-xs text-muted-foreground">
          <TLatin text={(vars) => t('plugins.page.version', vars)} values={{ version }} />
        </span>
      )}
    </div>
  );
}
