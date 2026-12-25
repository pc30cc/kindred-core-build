/**
 * Super Admin → Voice & Video, the provider cards (LiveKit, Agora): every text
 * field saves when it loses focus, only what changed is sent, and the answer
 * to one save leaves a text still being typed in another field alone. A
 * refused value goes back to the stored one, and egress without a store for
 * the recordings is said.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const api = vi.hoisted(() => ({ agora: {} as Record<string, unknown>, livekit: {} as Record<string, unknown>, puts: [] as unknown[], answers: [] as Array<() => void>, refuse: null as string | null }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/admin-calls-api', async (orig) => {
  const merge = (cur: Record<string, unknown>, patch: Record<string, unknown>) => {
    const next = { ...cur, ...patch };
    for (const k of ['recording_config', 'recording_storage']) {
      if (patch[k]) next[k] = { ...(cur[k] as object), ...(patch[k] as object) };
    }
    return next;
  };
  /** The server's answer waits until the test lets it through. */
  const held = <T,>(value: () => T) => new Promise<T>((resolve, reject) => {
    api.answers.push(() => (api.refuse ? reject(new Error(api.refuse)) : resolve(value())));
  });
  return {
    ...(await orig<typeof import('@/lib/admin-calls-api')>()),
    fetchAgoraConfig: async () => ({ agora: api.agora }),
    fetchLiveKitConfig: async () => ({ livekit: api.livekit }),
    updateAgoraConfig: (patch: Record<string, unknown>) => {
      api.puts.push(patch);
      return held(() => ({ agora: (api.agora = merge(api.agora, patch)) }));
    },
    updateLiveKitConfig: (patch: Record<string, unknown>) => {
      api.puts.push(patch);
      return held(() => ({ livekit: (api.livekit = merge(api.livekit, patch)) }));
    },
  };
});

import { AgoraExternalProviderPanel } from '@/components/admin/calls/AgoraExternalProviderPanel';
import { LiveKitSelfHostedProviderPanel } from '@/components/admin/calls/LiveKitSelfHostedProviderPanel';

beforeEach(() => {
  api.puts = [];
  api.answers = [];
  api.refuse = null;
  api.agora = {
    enabled: true, app_id: 'app-1', app_certificate_present: true, token_secret_present: false, region: 'eu', webhook_url: null,
    recording_config: { enabled: true, storage_vendor: 's3', storage_bucket: 'calls' },
  };
  api.livekit = {
    enabled: true, api_key_present: true, api_secret_present: true, rtc_url: 'wss://sfu.example.test', ws_url: 'wss://signal.example.test',
    egress_enabled: true, egress_url: null, region: null, webhook_secret_present: false, turn_domain: null,
    recording_storage: { vendor: 's3', bucket: 'calls', region: null, endpoint: null, force_path_style: false, access_key_present: true, secret_key_present: true },
  };
});
afterEach(cleanup);

const show = (panel: JSX.Element) => render(<I18nProvider initialLocale="en" initialTranslations={en}>{panel}</I18nProvider>);
const box = async (value: string) => (await screen.findByDisplayValue(value)) as HTMLInputElement;
const type = (input: HTMLInputElement, value: string) => fireEvent.change(input, { target: { value } });
const answer = () => act(async () => { api.answers.shift()!(); });

describe('Agora', () => {
  it('saves each text field when it loses focus, and sends that field alone', async () => {
    show(<AgoraExternalProviderPanel />);
    const appId = await box('app-1');
    type(appId, 'app-2');
    fireEvent.blur(appId);
    await answer();
    const webhook = screen.getByPlaceholderText('https://your-host/api/calls/agora/webhook') as HTMLInputElement;
    type(webhook, 'https://panel.example.test/hook');
    fireEvent.blur(webhook);
    await answer();
    const bucket = await box('calls');
    type(bucket, 'recordings');
    fireEvent.blur(bucket);
    await answer();
    expect(api.puts).toEqual([
      { app_id: 'app-2' },
      { webhook_url: 'https://panel.example.test/hook' },
      { recording_config: { storage_bucket: 'recordings' } },
    ]);
    // Nothing left to save.
    fireEvent.blur(bucket);
    expect(api.puts).toHaveLength(3);
  });

  it('keeps what is typed in the next field while a save is answered', async () => {
    show(<AgoraExternalProviderPanel />);
    const appId = await box('app-1');
    type(appId, ' app-2 ');
    fireEvent.blur(appId);
    const region = await box('eu');
    type(region, 'eu-west');
    await answer();
    expect(appId.value).toBe('app-2');
    expect(region.value).toBe('eu-west');
    fireEvent.blur(region);
    expect(api.puts).toEqual([{ app_id: 'app-2' }, { region: 'eu-west' }]);
  });
});

describe('LiveKit', () => {
  it('keeps what is typed in other fields while a save is answered, storage fields included', async () => {
    show(<LiveKitSelfHostedProviderPanel />);
    const rtc = await box('wss://sfu.example.test');
    const ws = await box('wss://signal.example.test');
    const bucket = await box('calls');
    type(rtc, 'wss://sfu2.example.test');
    fireEvent.blur(rtc);
    type(ws, 'wss://signal2.example.test');
    type(bucket, 'recordings');
    await answer();
    expect([rtc.value, ws.value, bucket.value]).toEqual(['wss://sfu2.example.test', 'wss://signal2.example.test', 'recordings']);
    fireEvent.blur(ws);
    fireEvent.blur(bucket);
    await waitFor(() => expect(api.puts).toEqual([
      { rtc_url: 'wss://sfu2.example.test' },
      { ws_url: 'wss://signal2.example.test' },
      { recording_storage: { bucket: 'recordings' } },
    ]));
  });
});

describe('a refused value', () => {
  it('goes back to the stored one; a text still being typed stays', async () => {
    api.refuse = 'rtc_url: Invalid url';
    show(<LiveKitSelfHostedProviderPanel />);
    const rtc = await box('wss://sfu.example.test');
    const ws = await box('wss://signal.example.test');
    type(rtc, 'not an address');
    fireEvent.blur(rtc);
    type(ws, 'wss://signal2.example.test');
    await answer();
    expect([rtc.value, ws.value]).toEqual(['wss://sfu.example.test', 'wss://signal2.example.test']);
    cleanup();
    show(<AgoraExternalProviderPanel />);
    const appId = await box('app-1');
    type(appId, 'x'.repeat(200));
    fireEvent.blur(appId);
    await answer();
    expect(appId.value).toBe('app-1');
  });
});

describe('egress', () => {
  const warning = () => screen.queryByText(en.admin.voiceVideo.livekit.egressNoStore);

  it('on without a store: said; with one, or off: nothing to say', async () => {
    show(<LiveKitSelfHostedProviderPanel />);
    await box('calls');
    expect(warning()).toBeNull();
    cleanup();
    const store = api.livekit.recording_storage as object;
    api.livekit = { ...api.livekit, recording_storage: { ...store, secret_key_present: false } };
    show(<LiveKitSelfHostedProviderPanel />);
    await box('calls');
    expect(warning()).not.toBeNull();
    cleanup();
    api.livekit = { ...api.livekit, egress_enabled: false };
    show(<LiveKitSelfHostedProviderPanel />);
    await box('wss://sfu.example.test');
    expect(warning()).toBeNull();
  });
});
