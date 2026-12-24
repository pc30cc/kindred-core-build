/**
 * What a member sees in place of a workspace they no longer have: suspended
 * by its team, or no longer a member (useWorkspaceAccess). The other
 * workspaces and the sign-out stay in reach.
 */
import { Link } from 'react-router-dom';
import { LogOut, ShieldX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { useAuth } from '@/features/auth/AuthContext';
import type { LostAccess } from '@/hooks/useWorkspaceAccess';

export function WorkspaceAccessNotice({ lost, name, others }: {
  lost: LostAccess;
  name: string | null;
  others: ReadonlyArray<{ id: string; slug: string; name?: string | null }>;
}) {
  const { t, dir } = useTranslation();
  const { signOut } = useAuth();
  const text = lost === 'suspended' ? 'workspaceAccess.suspended' : 'workspaceAccess.removed';

  return (
    <main dir={dir} data-testid={`workspace-access-${lost}`} className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-md space-y-6 text-center">
        <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-2xl bg-destructive/10">
          <ShieldX className="h-10 w-10 text-destructive/60" aria-hidden />
        </div>
        <div className="space-y-2" role="status">
          {name && <p className="text-sm font-medium text-muted-foreground"><bdi>{name}</bdi></p>}
          <h1 className="text-xl font-bold tracking-tight text-foreground">{t(`${text}Title`)}</h1>
          <p className="mx-auto max-w-sm text-sm leading-relaxed text-muted-foreground">{t(`${text}Desc`)}</p>
        </div>
        {others.length > 0 && (
          <nav className="space-y-2" aria-label={t('workspaceAccess.others')}>
            <p className="text-xs text-muted-foreground">{t('workspaceAccess.others')}</p>
            <div className="flex max-h-60 flex-col gap-2 overflow-y-auto">
              {others.map((w) => (
                <Button key={w.id} asChild variant="outline" className="shrink-0">
                  <Link to={`/${encodeURIComponent(w.slug)}`}><bdi className="truncate">{w.name || w.slug}</bdi></Link>
                </Button>
              ))}
            </div>
          </nav>
        )}
        <Button variant="ghost" onClick={() => void signOut()} className="gap-2">
          <LogOut className="h-4 w-4 rtl:rotate-180" aria-hidden />
          {t('workspaceRedirect.signOut')}
        </Button>
      </div>
    </main>
  );
}
