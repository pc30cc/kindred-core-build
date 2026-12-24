/**
 * Every dialog and side sheet of the panel has a name for a screen reader:
 * a title inside it, visually hidden where the design shows no heading. The
 * alerts sheet is opened as a person opens it; the rest is read from the
 * sources.
 */
import { describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { TooltipProvider } from '@/components/ui/tooltip';

vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1' }, isLoading: false }),
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/hooks/useWorkspaceAlerts', () => ({
  useWorkspaceAlerts: () => ({ data: { alerts: [] }, isLoading: false }),
  useDismissWorkspaceAlerts: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { AlertsMenu } from '@/components/layout/AlertsMenu';

describe('dialogs carry a name', () => {
  it('the alerts sheet is named by its heading', () => {
    render(
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter><TooltipProvider><AlertsMenu /></TooltipProvider></MemoryRouter>
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: en.nav.viewAlerts }));
    expect(screen.getByRole('dialog', { name: en.alerts.title })).toHaveAccessibleDescription(en.alerts.empty.title);
  });

  it('no file opens a dialog, a sheet or a command palette without a title', () => {
    const src = join(process.cwd(), 'src');
    const files = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.tsx') && !/^(test|components\/ui)\//.test(f));
    expect(files.length).toBeGreaterThan(300);
    const unnamed = files.filter((f) => {
      const text = readFileSync(join(src, f), 'utf8');
      return /<(?:(?:Sheet|Dialog|AlertDialog|Drawer)Content|CommandDialog)\b/.test(text)
        && !/<(?:Sheet|Dialog|AlertDialog|Drawer)Title\b/.test(text);
    });
    expect(unnamed).toEqual([]);
  });
});
