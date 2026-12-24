/** Our plugin for the shop's site, as a plain link to the file this build offers. */
import type { ReactNode } from 'react';
import { Download } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { TLatin } from '@/features/aiModels/shared';
import { useTranslation } from '@/i18n';

export function DownloadLink({ path, children, ...look }: { path: string; children: ReactNode } & Pick<ButtonProps, 'size' | 'variant'>) {
  return (
    <Button asChild {...look}>
      <a href={path} download>
        <Download aria-hidden />
        <span>{children}</span>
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
