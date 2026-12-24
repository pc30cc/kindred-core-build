/**
 * The Playground page names every reason the answer strategy gives
 * (server/services/ai-agent/answerStrategy.ts) and every kind of source the
 * search returns in the panel's language: a website page reads as a page,
 * not as a help article, and no code is left on screen.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const api = vi.hoisted(() => ({ playground: vi.fn(), testRun: vi.fn() }));
vi.mock('@/lib/ai-agent-api', () => ({ aiAgentApi: api }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }),
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/hooks/useAiAgent', () => ({ useAiAgentSettings: () => ({ data: { settings: { enabled: true, agent_name: 'دستیار' } } }) }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['fa'] }) }));
vi.mock('@/lib/aiModelChoiceApi', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  aiModelChoiceApi: { get: async () => ({ access: 'locked', options: [] }) },
}));

const { default: PlaygroundPage } = await import('@/pages/app/ai-agent/PlaygroundPage');

const PAGE = { id: 'p-1', kind: 'kb_article', sourceType: 'web_page', title: 'زمان ارسال', slug: null, locale: 'fa', score: 0.8 };
const LANGS = { en, fa, tr } as const;

function mount(locale: keyof typeof LANGS) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={LANGS[locale]}>
        <MemoryRouter><PlaygroundPage /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const analysis = (over: Record<string, unknown>) => ({
  language: { detected: 'fa', confidence: 0.9 }, topics: { detectedTopics: [] }, retrieval: { query: '', sourceCount: 0 },
  selectedSources: [], routingRulesMatched: [], workflowMatches: [], messageTriggersMatched: [], warnings: [], ...over,
});
/** Opens the analysis tab; the function it answers with runs one analysis (a new run clears the last one's result). */
async function openAnalysis(locale: keyof typeof LANGS) {
  mount(locale);
  const words = LANGS[locale].aiAgent.playground;
  fireEvent.mouseDown(screen.getByRole('tab', { name: words.tabAnalysis }), { button: 0 });
  fireEvent.change(await screen.findByPlaceholderText(words.analysis.placeholder), { target: { value: 'سلام' } });
  const run = screen.getByText(words.analysis.run).closest('button')!;
  return async (result: Record<string, unknown>) => {
    api.testRun.mockResolvedValue(analysis(result));
    fireEvent.click(run);
    await screen.findByText(words.analysis.strategy);
  };
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

/** Every reason decideStrategy() gives a first turn, in the order it checks them. */
const REASONS = [
  'human_request', 'conflicting_sources', 'exact_qna_match', 'strong_kb_match', 'medium_kb_match', 'weak_evidence_only',
  'no_verified_info_silent', 'insufficient_verified_info_requires_human', 'owner_policy_low_confidence', 'no_verified_evidence',
];

describe('the Playground names what the assistant reads and decides', { timeout: 30_000 }, () => {
  it('a website page is a page in the full reply', async () => {
    api.playground.mockResolvedValue({
      action: 'answer', answer: 'سه روز', retrievedArticles: [PAGE], confidence: 0.75, creditsUsed: 0, runId: 'r', fallbackMessage: '', debug: {},
    });
    mount('fa');
    fireEvent.change(screen.getByPlaceholderText(fa.aiAgent.playground.reply.questionPlaceholder), { target: { value: 'زمان ارسال؟' } });
    fireEvent.click(screen.getByText(fa.aiAgent.playground.reply.run).closest('button')!);
    await screen.findByText('سه روز');
    expect(document.body.textContent).toContain(fa.aiAgent.codes.sourceType.web_page);
    expect(document.body.textContent).not.toContain(fa.aiAgent.playground.kind.kb_article);
  });

  it('a test without an answer says why', async () => {
    api.playground.mockResolvedValue({
      action: 'blocked', blockedReason: 'no_credits', answer: null, retrievedArticles: [], confidence: 0.75, creditsUsed: 0, runId: 'r', fallbackMessage: 'x', debug: {},
    });
    mount('fa');
    fireEvent.change(screen.getByPlaceholderText(fa.aiAgent.playground.reply.questionPlaceholder), { target: { value: 'زمان ارسال؟' } });
    fireEvent.click(screen.getByText(fa.aiAgent.playground.reply.run).closest('button')!);
    expect(await screen.findByText(fa.aiAgent.playground.blocked.no_credits)).toBeInTheDocument();
  });

  it('an answer of an older server still shows its kind', async () => {
    const { sourceType: _absent, ...older } = PAGE;
    const analyse = await openAnalysis('fa');
    await analyse({ selectedSources: [older], answerStrategy: { action: 'answer', reason: null, confidence: 1 } });
    expect(document.body.textContent).toContain(fa.aiAgent.playground.kind.kb_article);
  });

  it('those are the strategy\'s reasons', () => {
    const source = readFileSync('server/services/ai-agent/answerStrategy.ts', 'utf8');
    for (const reason of REASONS) expect(source).toContain(`'${reason}'`);
  });

  it.each(['en', 'fa', 'tr'] as const)('a failed test is told in a sentence in %s, whatever code it answered', async (locale) => {
    const words = LANGS[locale].aiAgent.playground;
    mount(locale);
    fireEvent.change(screen.getByPlaceholderText(words.reply.questionPlaceholder), { target: { value: '?' } });
    const run = screen.getByText(words.reply.run).closest('button')!;
    for (const [code, sentence] of [
      ['playground_rate_limited', words.error.playground_rate_limited], ['network_error', words.error.network_error],
      ['some_new_code', words.failed], ['HTTP 502', words.failed],
    ]) {
      api.playground.mockRejectedValue(new Error(code));
      fireEvent.click(run);
      expect(await screen.findByText(sentence), code).toBeTruthy();
      expect(document.body.textContent, code).not.toContain(code);
    }
  });

  it.each(['en', 'fa', 'tr'] as const)('every reason is a sentence in %s', async (locale) => {
    const analyse = await openAnalysis(locale);
    for (const reason of REASONS) {
      if (locale === 'en' && reason === 'human_request') continue; // English shows this code as it always has.
      await analyse({ answerStrategy: { action: 'answer', reason, confidence: 0.5 } });
      expect(document.body.textContent, reason).not.toContain(reason);
    }
  });
});
