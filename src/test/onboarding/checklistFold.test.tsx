/**
 * The setup checklist never lies over the page it leads to: it starts folded
 * on a phone, and following one of its steps folds it, on every width.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { SetupChecklist } from '@/features/onboarding/SetupChecklist';
import { unfoldChecklist } from '@/features/onboarding/checklistFold';

const width = window.innerWidth;
afterEach(() => { cleanup(); localStorage.clear(); window.innerWidth = width; });

function Where() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}

function mount(at: number) {
  window.innerWidth = at;
  return render(
    <I18nProvider initialLocale="en" initialTranslations={en}>
      <MemoryRouter>
        <SetupChecklist
          workspaceId="ws" items={['widget', 'kb']} steps={{ widget: false, channel: false, kb: false, ai: false, team: false }}
          wsPath={(p) => `/shop${p}`} onClose={vi.fn()} onReplay={vi.fn()}
        />
        <Where />
      </MemoryRouter>
    </I18nProvider>,
  );
}
const drawn = () => document.querySelector('[data-onboarding^="checklist"]')?.getAttribute('data-onboarding');

describe('the setup checklist', () => {
  it('starts as the pill on a phone, open on a computer', () => {
    mount(390);
    expect(drawn()).toBe('checklist-pill');
    cleanup();
    mount(1400);
    expect(drawn()).toBe('checklist');
  });

  it('asked for by name ("Show the checklist"), it is open on a phone too', () => {
    unfoldChecklist('ws');
    mount(390);
    expect(drawn()).toBe('checklist');
  });

  it('folds when a step is followed, and stays folded', () => {
    const view = mount(1400);
    fireEvent.click(view.container.querySelector('[data-onboarding-action="checklist-widget"]')!);
    expect(view.container.querySelector('output')!.textContent).toBe('/shop/widget?tab=install');
    expect(drawn()).toBe('checklist-pill');
    cleanup();
    mount(1400);
    expect(drawn()).toBe('checklist-pill');
  });
});

it('asks the page for room under its end while it is open, and only then', () => {
  const view = mount(1400);
  expect(document.documentElement.dataset.checklist).toBe('open');
  view.unmount();
  expect(document.documentElement.dataset.checklist).toBeUndefined();
  mount(390);
  expect(document.documentElement.dataset.checklist).toBeUndefined();
});
