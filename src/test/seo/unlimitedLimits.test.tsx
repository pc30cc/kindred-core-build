/**
 * A limit of the plan that is unlimited opens the feature and reads
 * "Unlimited": the server answers it with the most the platform does and its
 * key in `unlimited`; a raw -1 (an answer kept from before) is read the same.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import en from '@/i18n/locales/en';
import { limitIsUnlimited, limitLabel } from '@/lib/planLimitLabel';

const text = (key: string, values: Record<string, unknown> = {}): string => {
  const found = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], en) as string ?? key;
  return found.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name] ?? ''));
};
const { answers } = vi.hoisted(() => ({ answers: {} as Record<string, unknown> }));

/** Every hook of a module, answering what the test set for it. */
async function quiet(load: () => Promise<object>) {
  const names = Object.keys(await load()).filter((name) => name.startsWith('use'));
  return Object.fromEntries(names.map((name) => [name, () => ({ data: answers[name], isLoading: false, isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() })]));
}

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: text, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => p }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('@/pages/app/seo/SeoPage', () => ({ GradientStatCard: () => null }));
vi.mock('@/themes/art/charts/useArtCharts', () => ({ useArtCharts: () => null }));
vi.mock('@/hooks/useSeo', async (original) => quiet(original as () => Promise<object>));
vi.mock('@/hooks/useBrandRadar', async (original) => quiet(original as () => Promise<object>));
vi.mock('@/hooks/useWebAnalytics', async (original) => quiet(original as () => Promise<object>));

const { BrandRadarSection } = await import('@/pages/app/seo/BrandRadarSection');
const { WebAnalyticsSection } = await import('@/pages/app/seo/WebAnalyticsSection');
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const page = (node: ReactNode) => render(<MemoryRouter>{node}</MemoryRouter>);
const MANY = 2_147_483_647;

beforeEach(() => {
  for (const key of Object.keys(answers)) delete answers[key];
  answers.useFunnels = { funnels: [] };
  // Read, and nothing saved yet.
  answers.useBrandRadarSettings = { settings: null };
  answers.useBrandRadarTopics = { topics: [] };
});

describe('the words', () => {
  it('a limit reads as its number, an unlimited one as the word', () => {
    expect(limitLabel({ limits: { a: 5 }, unlimited: [] }, 'a', 'Unlimited')).toBe(5);
    expect(limitLabel({ limits: { a: MANY }, unlimited: ['a'] }, 'a', 'Unlimited')).toBe('Unlimited');
    expect(limitLabel({ limits: { a: -1 } }, 'a', 'Unlimited')).toBe('Unlimited');
    expect(limitIsUnlimited(undefined, 'a')).toBe(false);
  });
});

describe.each([
  ['resolved by the server', MANY, true],
  ['as a raw -1', -1, false],
])('unlimited, %s', (_name, value, named) => {
  it('funnels can be created', () => {
    answers.useWebAnalyticsLimits = { limits: { web_analytics_max_funnels: value }, unlimited: named ? ['web_analytics_max_funnels'] : undefined };
    page(<WebAnalyticsSection workspaceId="ws-1" subsectionKey="funnels" />);
    expect(screen.getAllByRole('button', { name: new RegExp(en.seo.webAnalytics.funnels.create, 'i') })[0]).toBeEnabled();
  });

  it('Brand Radar takes competitors and topics, and says Unlimited', () => {
    const keys = ['brand_radar_max_competitors', 'brand_radar_max_topics'];
    answers.useBrandRadarLimits = { limits: Object.fromEntries(keys.map((k) => [k, value])), unlimited: named ? keys : undefined };
    page(<BrandRadarSection workspaceId="ws-1" subsectionKey="settings" />);
    expect(screen.getByPlaceholderText(en.seo.brandRadar.settings.competitorPlaceholder)).toBeEnabled();
    expect(screen.getByText('Tracked competitors (0/Unlimited)')).toBeInTheDocument();
    expect(screen.getByText(/^0\/Unlimited topics/)).toBeInTheDocument();
  });
});

it('a limit of 0 is still closed', () => {
  answers.useWebAnalyticsLimits = { limits: { web_analytics_max_funnels: 0 }, unlimited: [] };
  page(<WebAnalyticsSection workspaceId="ws-1" subsectionKey="funnels" />);
  expect(screen.getAllByRole('button', { name: new RegExp(en.seo.webAnalytics.funnels.create, 'i') })[0]).toBeDisabled();
});
