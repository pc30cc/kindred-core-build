/**
 * The contact panel is as narrow as 240px: what its rows say goes on in a
 * second line, a sentence is never cut.
 *
 * @vitest-environment jsdom
 */
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { VisitorNetworkCard } from '@/features/visitors/VisitorNetworkCard';
import { ChannelIdentityCard } from '@/components/inbox/ChannelBadge';
import type { VisitorNetworkProfile } from '@/hooks/useVisitorNetwork';

const t = (k: string) => k;
const profile = {
  ip: { locked: true, display: null },
  geo: { country: 'United States', country_code: 'US', region: 'California', city: 'San Francisco', timezone: 'America/Argentina/Buenos_Aires' },
} as unknown as VisitorNetworkProfile;

/** Whether the text's own element, or one around it in the card, keeps it on one line. */
function cut(text: string | RegExp): boolean {
  for (let el: HTMLElement | null = screen.getByText(text); el; el = el.parentElement) {
    if (/(^|\s)(truncate|whitespace-nowrap|text-ellipsis)(\s|$)/.test(el.className)) return true;
  }
  return false;
}

afterEach(() => cleanup());

it('the visitor network card: the plan sentence, the place and the time zone', () => {
  render(<QueryClientProvider client={new QueryClient()}><VisitorNetworkCard workspaceId="ws-1" profile={profile} t={t} /></QueryClientProvider>);
  expect([cut('visitors.ipPlanLocked'), cut(/San Francisco/), cut(/Buenos_Aires/)]).toEqual([false, false, false]);
});

it("the channel card: a workspace's name", () => {
  render(<ChannelIdentityCard t={t} metadata={{ channel: 'platform_support', platform_workspace_name: 'A shop with quite a long name of its own' }} />);
  expect(cut(/A shop with/)).toBe(false);
});
