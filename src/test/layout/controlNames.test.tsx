/**
 * Controls that show an icon or a photo only, and fields with their name
 * beside them, carry that name for a screen reader.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ListField, SelectField, SwitchField, TextAreaField, TextField } from '@/components/admin/settings/SettingsFields';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => `/acme${p}`, useCurrentWorkspace: () => ({ id: 'ws-1' }) }));
vi.mock('@/hooks/useWorkspaceRole', async (original) => ({ ...(await original<object>()), useWorkspaceRole: () => ({ data: 'owner' }) }));
vi.mock('@/hooks/useWorkspaceSections', () => ({ useWorkspaceSections: () => ({ visible: () => true }) }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'classic' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me', email: 'me@example.com' }, signOut: async () => {} }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: { full_name: 'Sam Example' } }) }));
vi.mock('@/features/branding/BrandingContext', () => ({ useBrandingContext: () => ({ platformName: 'Platform' }) }));
vi.mock('@/hooks/useTeamPresence', () => ({ useTeamPresence: () => ({ data: undefined }) }));
vi.mock('@/lib/availability-api', () => ({ fetchAvailability: async () => ({}), updateAvailability: async () => ({}) }));
vi.mock('@/features/onboarding/api', () => ({ useOnboardingState: () => ({ data: undefined }) }));

const { SettingsLayout } = await import('@/components/layout/SettingsLayout');
const { UserMenu } = await import('@/components/layout/UserMenu');

const show = (page: React.ReactNode) => render(
  <QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/acme/settings/profile']}>{page}</MemoryRouter></QueryClientProvider>,
);
afterEach(cleanup);

describe('names for a screen reader', () => {
  it('the account button, whose texts are hidden on a phone', () => {
    show(<UserMenu />);
    expect(screen.getByRole('button').getAttribute('aria-label')).toMatch(/^nav\.userProfile, Sam Example/);
  });

  it('Escape closes the account menu', () => {
    show(<UserMenu />);
    const button = screen.getByRole('button');
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('the sign-out stays in sight under the part of the account menu that scrolls', () => {
    show(<UserMenu />);
    fireEvent.click(screen.getByRole('button'));
    const list = document.querySelector('[data-account-menu-list]') as HTMLElement;
    expect(list.className).toMatch(/overflow-y-auto/);
    expect(list.contains(screen.getByText('nav.manageAccount'))).toBe(true);
    expect(list.contains(screen.getByText('auth.logout'))).toBe(false);
  });

  it('the way back from settings, in the classic look too', () => {
    show(<SettingsLayout />);
    expect(document.querySelector('[data-section-nav-back]')).toHaveAccessibleName('common.back');
  });

  it('the fields of the Super Admin settings pages', () => {
    const none = () => {};
    show(<>
      <TextField label="Feed" value="" onChange={none} />
      <TextAreaField label="Notes" value="" onChange={none} />
      <SelectField label="Channel" value="a" onChange={none} options={[{ value: 'a', label: 'A' }]} />
      <SwitchField label="Automatic" checked onChange={none} />
      <ListField label="Domains" values={['x']} onChange={none} addLabel="Add" removeLabel="Remove" />
    </>);
    expect(screen.getByRole('textbox', { name: 'Feed' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Notes' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Channel' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Automatic' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Domains' })).toBeInTheDocument();
  });
});
