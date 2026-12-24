/**
 * Ctrl/⌘ K opens the panel's search with any keyboard layout: a layout of
 * another alphabet names its own letter in `key`, a Latin one its own.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { isSearchKey } from '@/lib/shortcuts';
import { holdPanelShortcuts } from '@/features/onboarding/heldKeys';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'rtl', locale: 'fa' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => p }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useWorkspaceSections', () => ({ useWorkspaceSections: () => ({ isAdmin: true, visible: () => true, plan: { module: () => true, feature: () => true } }) }));

const { CommandPalette } = await import('@/components/layout/CommandPalette');
const { AdminCommandPalette } = await import('@/components/layout/AdminCommandPalette');

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};
afterEach(cleanup);

const PERSIAN = { key: 'ن', code: 'KeyK', ctrlKey: true };

describe('the search shortcut', () => {
  it('opens the panel\'s search on a Persian layout', () => {
    render(<MemoryRouter><CommandPalette /></MemoryRouter>);
    expect(fireEvent.keyDown(document.body, PERSIAN)).toBe(false);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('and Super Admin\'s', () => {
    const onOpenChange = vi.fn();
    render(<MemoryRouter><AdminCommandPalette open={false} onOpenChange={onOpenChange} /></MemoryRouter>);
    fireEvent.keyDown(document.body, PERSIAN);
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it('is held while the guide is on screen, the browser\'s own with it', () => {
    const event = new KeyboardEvent('keydown', { ...PERSIAN, cancelable: true });
    expect(holdPanelShortcuts(event)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it('is the letter of a Latin layout, wherever its key is; a key without a name is none', () => {
    expect(isSearchKey({ key: 'K', code: 'KeyV' })).toBe(true);
    expect(isSearchKey({ key: 't', code: 'KeyK' })).toBe(false);
    expect(isSearchKey({ key: undefined as never, code: '' })).toBe(false);
  });
});
