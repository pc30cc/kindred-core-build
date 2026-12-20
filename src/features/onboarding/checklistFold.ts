/**
 * Whether the setup checklist is folded into its pill, per workspace, on this
 * browser (SetupChecklist). Private mode or a full storage only forgets it.
 */
const FOLD_KEY = 'onboarding-checklist-folded';

export function readFolded(workspaceId: string): boolean | null {
  try {
    const raw = window.localStorage.getItem(`${FOLD_KEY}:${workspaceId}`);
    return raw === '1' ? true : raw === '0' ? false : null;
  } catch {
    return null;
  }
}

export function writeFolded(workspaceId: string, folded: boolean) {
  try {
    window.localStorage.setItem(`${FOLD_KEY}:${workspaceId}`, folded ? '1' : '0');
  } catch {
    /* private mode: the fold is only for this page */
  }
}

/** Open the checklist the next time it is drawn (the tour's last card, "Show the checklist"). */
export function unfoldChecklist(workspaceId: string) {
  writeFolded(workspaceId, false);
}
