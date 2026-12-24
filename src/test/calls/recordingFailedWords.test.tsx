/**
 * A recording that failed is said to the operator in words
 * (OperatorRecordingControls); the recorder's own text is a tooltip for
 * whoever looks into it.
 *
 * @vitest-environment jsdom
 */
import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const RAW = 'LiveKit StartRoomCompositeEgress failed: deadline_exceeded';
vi.mock('@/lib/call-center-api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/call-center-api')>();
  return { ...real, callCenterApi: { ...real.callCenterApi, getRecordingStatus: async () => ({
    recording_state: 'failed', last_error: RAW, consent_given: true, capability: { effective_enabled: true },
  }) } };
});
const { RecordingStatusStrip, RecordingToolbarButton, useOperatorRecording } = await import('@/features/calls/OperatorRecordingControls');

function Strip() {
  const rec = useOperatorRecording('ws', 'call', true);
  return <><RecordingToolbarButton rec={rec} /><RecordingStatusStrip rec={rec} /></>;
}

it('says that it failed and what can be done, never the recorder\'s text', async () => {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}><MemoryRouter>
      <I18nProvider initialLocale="en" initialTranslations={en}><Strip /></I18nProvider>
    </MemoryRouter></QueryClientProvider>,
  );
  const words = await screen.findByText(en.callCenter.rec.failedHint);
  expect(container.textContent).not.toContain('LiveKit');
  expect(words.title).toBe(RAW);
});
