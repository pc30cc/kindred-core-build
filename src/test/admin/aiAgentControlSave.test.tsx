/**
 * Super Admin → AI Agent control: a save stores what was sent and nothing
 * else is dropped, whatever was changed while it ran or while the settings
 * are read again; a number stays as it is typed.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  patches: [] as Record<string, unknown>[],
  finish: null as null | (() => void),
}));
vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: {
    getPlatformSettings: async () => ({ settings: { ...srv.settings } }),
    getAiProactiveStats: async () => null,
    updatePlatformSettings: (patch: Record<string, unknown>) => new Promise((resolve) => {
      srv.patches.push(patch);
      srv.finish = () => {
        srv.settings = { ...srv.settings, ...patch, updated_at: `v${srv.patches.length}` };
        resolve({ settings: { ...srv.settings } });
      };
    }),
  },
}));
vi.mock('@/hooks/use-toast', () => ({ toast: () => undefined }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ isIran: true }) }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key, locale: 'en', dir: 'ltr' }) }));

import AiAgentControlPage from '@/pages/admin/AiAgentControlPage';

const K = 'admin.aiAgentControl';
const field = (label: string, role: string) => screen.getByText(`${K}.${label}`).parentElement!.parentElement!.querySelector<HTMLElement>(role)!;
const files = () => field('customer.files', '[role=switch]');
const qna = () => field('customer.qna', '[role=switch]');
const save = () => screen.getAllByRole('button').find((b) => b.querySelector('svg.lucide-save'))!;
const finish = () => act(async () => { srv.finish!(); await new Promise((r) => setTimeout(r, 20)); });

beforeEach(async () => {
  srv.patches = [];
  srv.settings = {
    id: 'p', updated_at: 'v0', ai_agent_enabled: true, files_enabled: false, qna_enabled: false, max_customer_visible_nav_items: 5,
    ai_proactive_nudge_enabled: true, ai_proactive_default_mode: 'off', ai_proactive_max_message_length: 200,
  };
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><AiAgentControlPage /></MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText(`${K}.customer.files`);
});

describe('AI Agent control', () => {
  it('keeps a change made while an earlier one is being saved', async () => {
    fireEvent.click(files());
    fireEvent.click(save());
    await waitFor(() => expect(srv.patches).toEqual([{ files_enabled: true }]));
    fireEvent.click(qna());
    await finish();
    expect(files().getAttribute('aria-checked')).toBe('true');
    expect(qna().getAttribute('aria-checked')).toBe('true');
    fireEvent.click(save());
    await waitFor(() => expect(srv.patches[1]).toEqual({ qna_enabled: true }));
    await finish();
    expect((save() as HTMLButtonElement).disabled).toBe(true);
  });

  it('a number below the minimum on its way to one above it is not rewritten', async () => {
    const input = () => screen.getByText(`${K}.proactive.maxMessageLength`).parentElement!.querySelector('input')!;
    fireEvent.change(input(), { target: { value: '3' } });
    expect(input().value).toBe('3');
    fireEvent.change(input(), { target: { value: '300' } });
    fireEvent.click(save());
    await waitFor(() => expect(srv.patches).toEqual([{ ai_proactive_max_message_length: 300 }]));
    fireEvent.change(input(), { target: { value: '3' } });
    fireEvent.blur(input());
    expect(input().value).toBe('40');
  });
});
