// @vitest-environment jsdom
import React from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { widgetBridgeEn } from '../../i18n/widgetBridge';
import { WidgetBridgeSettingsPanel } from '../../features/widget-bridge/SettingsPanel';
import WidgetBridgeInboxPage from '../../pages/app/WidgetBridgeInboxPage';

const state = vi.hoisted(() => ({
  enabled: true,
  lists: {} as Record<string, {urls:string[];includeShared:boolean}>,
  request: vi.fn(),
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'admin-1' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'workspace-1', slug: 'admin', owner_id: 'admin-1' }) }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({
  locale: 'en', dir: 'ltr', t: (key: string, vars?: Record<string, unknown>) => {
    let value: unknown = widgetBridgeEn;
    for (const part of key.split('.').slice(1)) value = (value as Record<string, unknown>)?.[part];
    return typeof value === 'string' ? Object.entries(vars ?? {}).reduce((text, [k, v]) => text.split(`{{${k}}}`).join(String(v)), value) : key;
  },
}) }));
vi.mock('@/features/widget-bridge/api', () => ({ bridgeRequest: (...args: unknown[]) => state.request(...args) }));

const contact = { id: 'site-1', name: 'Example support', url: 'https://example.com/', provider: 'auto', selectors: {}, enabled: true, deleting: false, status: 'connected', last_error: null, last_seen_at: null };
const inboxSite = { id: 'site-1', name: 'Example support', url: 'https://example.com/', enabled: true, deleting: false, last_error: null,
  ai_replied_at: null, ai_reply_label: null, first_sent_at: '2026-10-14T07:00:00Z', last_sent_at: '2026-10-14T07:00:00Z', sent: 1, uncertain: 0,
  replies: 1, last_reply_at: '2026-10-14T08:00:00Z', last_direction: 'inbound', last_body: 'Remote reply', last_delivery: 'received', last_at: '2026-10-14T08:00:00Z' };
function mount(component: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>{component}</MemoryRouter></QueryClientProvider>);
}
beforeEach(() => {
  state.enabled = true; state.lists = {};
  state.request.mockReset().mockImplementation(async (_workspace: string, path: string, method = 'GET', body?: unknown) => {
    if (path === '/settings' && method === 'GET') return { settings: { enabled: state.enabled, identity: { name: 'Default Admin', email: 'admin@example.com', phone: '+90555' } } };
    if (path === '/settings' && method === 'PUT') { state.enabled = (body as { enabled: boolean }).enabled; return { settings: body }; }
    if (path === '/site-lists') return {lists:state.lists};
    if (path.endsWith('/check')) return { check: { check_requested_at: '2026-12-18T07:00:00Z', checked_at: null, checking: true } };
    if (path === '/live') return { frame: { live: true, contactId: 'site-1', url: 'https://a-shop.ir/', step: 'sending', capturedAt: '2026-12-17T10:00:00Z', image: 'data:image/jpeg;base64,AAAA' } };
    if (path === '/directory') return { lists: [
      { key: 'goftino', label: 'Goftino', total: 2, messaged: 1, failed: 1, provider: 'goftino', body: 'Default hello' },
      { key: 'gapify', label: 'Gapify', total: 1, messaged: 0, provider: null, body: null },
    ] };
    if (path.startsWith('/directory/goftino?')) return { sites: [
      { domain: 'a-shop.ir', url: 'https://a-shop.ir/', widgets: ['Goftino'], contact_id: null, last_delivery: null, last_message_at: null, replied: false },
      { domain: 'b-shop.ir', url: 'https://b-shop.ir/', widgets: ['Goftino'], contact_id: 'c1', last_delivery: 'sent', last_message_at: '2026-12-17T10:00:00Z', replied: true },
    ], total: 2, hasMore: false };
    if (path.startsWith('/directory/gapify?')) return { sites: [], total: 0, hasMore: false };
    if (path === '/directory/goftino/next?limit=20') return { draft: { urls: ['https://a-shop.ir/'], provider: 'goftino', body: 'Default hello' } };
    if (path.startsWith('/site-lists/') && method === 'PUT') { const key=path.split('/').pop()!; state.lists={...state.lists,[key]:body as {urls:string[];includeShared:boolean}}; return {list:state.lists[key]}; }
    if (path === '/batches') return method === 'POST' ? { batch: { id: 'batch-1' } } : { batches: [] };
    if (path.startsWith('/batches/batch-1')) return { items: [] };
    if (path === '/directory/goftino/send') return { batch: { id: 'batch-1' }, count: 1 };
    if (path === '/contacts?aiReplied=true') return { contacts: [{ ...contact, ai_replied_at:'2026-10-14T10:00:00Z', ai_reply_source:'widget_label', ai_reply_label:'AI assistant' }], hasMore:false };
    if (path === '/contacts') return { contacts: [contact] };
    if (path.startsWith('/inbox?')) {
      const filter = new URLSearchParams(path.split('?')[1]).get('filter');
      const sites = [inboxSite, { ...inboxSite, id: 'site-2', name: 'quiet.ir', url: 'https://quiet.ir/', replies: 0, last_reply_at: null, last_direction: 'outbound', last_body: 'Hello from WebYar' }];
      return { sites: sites.filter(site => filter === 'all' || (filter === 'replied' ? site.replies > 0 : filter === 'unanswered' ? site.replies === 0 : false)),
        counts: { all: 2, replied: 1, unanswered: 1, ai: 0 }, hasMore: false };
    }
    if (path.endsWith('/messages') && method === 'GET') return { messages: [{ id: 'reply-1', body: 'Remote reply', direction: 'inbound', delivery: 'received', created_at: '2026-10-14T08:00:00Z' }], hasMore: false };
    return { message: { id: 'queued-1', delivery: 'queued' } };
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  vi.stubGlobal('crypto', { randomUUID: () => '00000000-0000-4000-8000-000000000010' });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Super Admin bridge UI', () => {
  it('saves default identity and disables the bridge through settings', async () => {
    mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
    const name = await screen.findByLabelText('Default name');
    fireEvent.change(name, { target: { value: 'My name' } });
    fireEvent.click(screen.getByLabelText('Enable widget bridge'));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(state.request).toHaveBeenCalledWith('workspace-1', '/settings', 'PUT', {
      roundSize:1, intervalSeconds:30, allowedProviders: ['platform','crisp','raychat','goftino','gapify','chatwoot','muchat','tawk-to','smartsupp','custom'], enabled: false, identity: { name: 'My name', email: 'admin@example.com', phone: '+90555' },
    }));
  });
  it('keeps a setting changed while an earlier save is still running', async () => {
    const original=state.request.getMockImplementation()!;
    let finish=()=>{};
    let stored: unknown=null;
    state.request.mockImplementation((...args: unknown[]) => {
      if (args[1]==='/settings' && args[2]==='PUT') return new Promise(resolve => { finish=()=>{ stored=args[3]; resolve({ settings: args[3] }); }; });
      if (args[1]==='/settings' && stored) return Promise.resolve({ settings: stored });
      return original(...args);
    });
    mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
    fireEvent.change(await screen.findByLabelText('Default name'), { target: { value: 'My name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(state.request).toHaveBeenCalledWith('workspace-1', '/settings', 'PUT', expect.anything()));
    fireEvent.click(screen.getByLabelText('Crisp'));
    await act(async () => { finish(); await new Promise(resolve => setTimeout(resolve, 20)); });
    expect((screen.getByLabelText('Crisp') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Default name') as HTMLInputElement).value).toBe('My name');
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(state.request).toHaveBeenLastCalledWith('workspace-1', '/settings', 'PUT', expect.objectContaining({
      allowedProviders: ['platform','raychat','goftino','gapify','chatwoot','muchat','tawk-to','smartsupp','custom'], identity: expect.objectContaining({ name: 'My name' }),
    })));
  });
  it('saves the provider selection and starts a deduplicated ordered website batch', async () => {
    mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
    await screen.findByLabelText('Default name');
    fireEvent.click(screen.getByLabelText('Crisp'));
    fireEvent.change(screen.getByLabelText('Sites per round (1–50)'), { target:{value:'3'} });
    fireEvent.change(screen.getByLabelText('Wait between sites (seconds, 0–3600)'), { target:{value:'60'} });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(state.request).toHaveBeenCalledWith('workspace-1', '/settings', 'PUT', expect.objectContaining({ roundSize:3,intervalSeconds:60,allowedProviders: ['platform','raychat','goftino','gapify','chatwoot','muchat','tawk-to','smartsupp','custom'] })));
    fireEvent.change(screen.getByLabelText('Website list (one per line)'), { target: { value: 'first.example.com\nhttps://first.example.com/#same\nsecond.example.com' } });
    fireEvent.change(screen.getByLabelText('Message for all sites'), { target: { value: 'Shared message' } });
    await waitFor(() => expect((screen.getByRole('button', { name:'Start sequential sending' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Start sequential sending' }));
    await waitFor(() => expect(state.request).toHaveBeenCalledWith('workspace-1','/batches','POST', {
      urls: ['https://first.example.com/','https://second.example.com/'], body: 'Shared message', auto: true, clientBatchId: '00000000-0000-4000-8000-000000000010',
    }));
  });
  it('continues only the reviewed batch version from the pause button', async () => {
    const original=state.request.getMockImplementation()!;
    state.request.mockImplementation(async (...args: unknown[]) => {
      if (args[1]==='/batches' && (!args[2] || args[2]==='GET')) return { batches:[{id:'paused-1',body:'Review me',status:'paused',review_version:7,round_size:1,interval_seconds:30,total:2,pending:1,sent:1,failed:0,uncertain:0,skipped:0}] };
      return original(...args);
    });
    mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
    fireEvent.click(await screen.findByRole('button',{name:'Approve and continue'}));
    await waitFor(()=>expect(state.request).toHaveBeenCalledWith('workspace-1','/batches/paused-1/continue','POST',{reviewVersion:7}));
  });
  it('continues a paused batch automatically to the end', async () => {
    const original=state.request.getMockImplementation()!;
    state.request.mockImplementation(async (...args: unknown[]) => {
      if (args[1]==='/batches' && (!args[2] || args[2]==='GET')) return { batches:[{id:'paused-1',body:'Review me',status:'paused',review_version:7,round_size:1,interval_seconds:30,total:2,pending:1,sent:1,failed:0,uncertain:0,skipped:0}] };
      return original(...args);
    });
    mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
    fireEvent.click(await screen.findByRole('button',{name:'Continue automatically to the end'}));
    await waitFor(()=>expect(state.request).toHaveBeenCalledWith('workspace-1','/batches/paused-1/continue','POST',{reviewVersion:7,auto:true}));
  });
  it('shows received replies and queues the admin’s message instead of opening a site in the UI', async () => {
    mount(<WidgetBridgeInboxPage />);
    fireEvent.click(await screen.findByRole('button', { name: /example\.com/ }));
    expect(await screen.findByText('Remote reply', { selector: '.whitespace-pre-wrap' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Write a message…'), { target: { value: 'Hello from my inbox' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(state.request).toHaveBeenCalledWith('workspace-1', '/contacts/site-1/messages', 'POST', {
      body: 'Hello from my inbox', clientMessageId: '00000000-0000-4000-8000-000000000010',
    }));
  });
  it('lists only messaged sites with their reply state, and filters by it', async () => {
    mount(<WidgetBridgeInboxPage />);
    const replied = await screen.findByRole('button', { name: /example\.com/ });
    expect(replied.textContent).toContain('Replied');
    const quiet = screen.getByRole('button', { name: /quiet\.ir/ });
    expect(quiet.textContent).toContain('No reply yet');
    expect(quiet.textContent).toContain('Hello from WebYar');
    expect(screen.queryByText('Waiting for worker')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /^Replied/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /quiet\.ir/ })).toBeNull());
    expect(state.request).toHaveBeenCalledWith('workspace-1', '/inbox?filter=replied');
  });
  it('keeps history visible but blocks the composer while disabled', async () => {
    state.enabled = false;
    mount(<WidgetBridgeInboxPage />);
    fireEvent.click(await screen.findByRole('button', { name: /example\.com/ }));
    expect(await screen.findByText('Remote reply', { selector: '.whitespace-pre-wrap' })).toBeTruthy();
    expect((screen.getByLabelText('Write a message…') as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
  });
});


it('prepares selected AI follow-ups without sending until the batch start button is pressed', async () => {
  mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
  await screen.findByText('AI assistant', {exact:false});
  const section = screen.getByText('Answered by AI').closest('section')!;
  fireEvent.click(section.querySelector('input[type="checkbox"]')!);
  fireEvent.click(screen.getByRole('button',{name:/Prepare selected sites for follow-up/}));
  expect((screen.getByLabelText('Website list (one per line)') as HTMLTextAreaElement).value).toBe(contact.url);
  expect(state.request.mock.calls.filter(call=>call[1]==='/batches' && call[2]==='POST')).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('Message for all sites'),{target:{value:'سلام'}});
  fireEvent.click(screen.getByRole('button',{name:'Start sequential sending'}));
  await waitFor(()=>expect(state.request).toHaveBeenCalledWith('workspace-1','/batches','POST',expect.objectContaining({urls:[contact.url],body:'سلام'})));
});


it('keeps provider drafts separate and combines shared sites only when opted in', async () => {
  state.lists={shared:{urls:['https://first.example.com/','https://shared.example.com/'],includeShared:false}};
  mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
  await screen.findByLabelText('Default name');
  const provider=screen.getByLabelText('Website list provider');
  const sites=screen.getByLabelText('Saved websites (one per line)');
  fireEvent.change(sites,{target:{value:'first.example.com\nsecond.example.com'}});
  fireEvent.change(provider,{target:{value:'crisp'}});
  expect((sites as HTMLTextAreaElement).value).toBe('');
  fireEvent.change(provider,{target:{value:'goftino'}});
  expect((sites as HTMLTextAreaElement).value).toBe('first.example.com\nsecond.example.com');
  fireEvent.click(screen.getByLabelText('Include shared websites for this provider'));
  fireEvent.click(screen.getByRole('button',{name:'Save website list'}));
  await screen.findByText('Website list saved.');
  fireEvent.click(screen.getByRole('button',{name:'Prepare saved list'}));
  expect((screen.getByLabelText('Website list (one per line)') as HTMLTextAreaElement).value).toBe('https://first.example.com/\nhttps://second.example.com/\nhttps://shared.example.com/');
  expect((screen.getByLabelText('Provider for this batch') as HTMLSelectElement).value).toBe('goftino');
  expect(state.request.mock.calls.filter(call=>call[1]==='/batches' && call[2]==='POST')).toHaveLength(0);
  fireEvent.click(screen.getByLabelText('Include shared websites for this provider'));
  fireEvent.click(screen.getByRole('button',{name:'Save website list'}));
  await waitFor(()=>expect((screen.getByRole('button',{name:'Prepare saved list'}) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button',{name:'Prepare saved list'}));
  expect((screen.getByLabelText('Website list (one per line)') as HTMLTextAreaElement).value).toBe('https://first.example.com/\nhttps://second.example.com/');
  fireEvent.change(screen.getByLabelText('Message for all sites'),{target:{value:'سلام'}});
  fireEvent.click(screen.getByRole('button',{name:'Start sequential sending'}));
  await waitFor(()=>expect(state.request).toHaveBeenCalledWith('workspace-1','/batches','POST',expect.objectContaining({provider:'goftino',urls:['https://first.example.com/','https://second.example.com/']})));
});

it('shows each imported list with its sites’ send state and prepares only a draft', async () => {
  mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
  expect(await screen.findByText('a-shop.ir')).toBeTruthy();
  expect(screen.getByText('b-shop.ir').parentElement!.textContent).toContain('Replied');
  expect(screen.getByText('a-shop.ir').parentElement!.textContent).toContain('Not messaged');
  fireEvent.click(screen.getByRole('button', { name: 'Prepare next sites not messaged' }));
  await waitFor(() => expect((screen.getByLabelText('Website list (one per line)') as HTMLTextAreaElement).value).toBe('https://a-shop.ir/'));
  expect((screen.getByLabelText('Message for all sites') as HTMLTextAreaElement).value).toBe('Default hello');
  expect((screen.getByLabelText('Provider for this batch') as HTMLSelectElement).value).toBe('goftino');
  expect(state.request.mock.calls.filter(call => call[1] === '/batches' && call[2] === 'POST')).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('List'), { target: { value: 'gapify' } });
  expect(await screen.findByText(widgetBridgeEn.directory.noAdapter)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Prepare next sites not messaged' })).toBeNull();
});

it('sends a whole list, or its failed sites again, in one click and opens the send tab', async () => {
  mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
  const all = await screen.findByRole('button', { name: 'Send to every site not messaged (1)' });
  expect((screen.getByRole('button', { name: 'Send again to failed sites (1)' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(all);
  await waitFor(() => expect(state.request).toHaveBeenCalledWith('workspace-1', '/directory/goftino/send', 'POST', { mode: 'new', clientBatchId: expect.any(String) }));
  expect(await screen.findByText('Sending the message', { exact: false })).toBeTruthy();
});

it('keeps the request id of an unanswered send for its own list', async () => {
  const original = state.request.getMockImplementation()!;
  const sent: Array<{ path: string; id: string }> = [];
  let made = 0;
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-${String(++made).padStart(12, '0')}`);
  state.request.mockImplementation(async (...args: unknown[]) => {
    const path = String(args[1]);
    if (path === '/directory') return { lists: ['goftino', 'crisp'].map(key => ({ key, label: key, total: 2, messaged: 1, failed: 0, provider: key, body: 'Default hello' })) };
    if (path.startsWith('/directory/crisp?')) return { sites: [], total: 0, hasMore: false };
    if (path.endsWith('/send')) { sent.push({ path, id: (args[3] as { clientBatchId: string }).clientBatchId }); throw new Error('Failed to fetch'); }
    return original(...args);
  });
  mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
  const button = () => screen.findByRole('button', { name: 'Send to every site not messaged (1)' });
  const send = async () => {
    const before = sent.length;
    fireEvent.click(await button());
    await waitFor(() => expect(sent).toHaveLength(before + 1));
    await screen.findByText(widgetBridgeEn.directory.sendError);
  };
  const pick = async (key: string) => fireEvent.change(await screen.findByLabelText(widgetBridgeEn.directory.list), { target: { value: key } });
  await send();
  await pick('crisp');
  // The other list's failure is not this one's.
  await waitFor(() => expect(screen.queryByText(widgetBridgeEn.directory.sendError)).toBeNull());
  await send();
  await pick('goftino');
  await send();
  expect(sent.map(value => value.path)).toEqual(['/directory/goftino/send', '/directory/crisp/send', '/directory/goftino/send']);
  expect(sent[1].id).not.toBe(sent[0].id);
  expect(sent[2].id).toBe(sent[0].id);
});

it('saves a list’s default message and blocks preparing until it is saved', async () => {
  mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
  const box = await screen.findByLabelText('Default message for this list') as HTMLTextAreaElement;
  await waitFor(() => expect(box.value).toBe('Default hello'));
  fireEvent.change(box, { target: { value: 'New hello' } });
  expect((screen.getByRole('button', { name: 'Prepare next sites not messaged' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Send to every site not messaged (1)' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Save default message' }));
  await waitFor(() => expect(state.request).toHaveBeenCalledWith('workspace-1', '/directory/goftino/message', 'PUT', { body: 'New hello' }));
});

it('opens the send tab on prepare and watches the live browser only there', async () => {
  mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
  await screen.findByText('a-shop.ir');
  expect(state.request.mock.calls.some(call => call[1] === '/live')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Prepare next sites not messaged' }));
  expect(await screen.findByText('Sending the message', { exact: false })).toBeTruthy();
  expect((screen.getByAltText('The worker browser page right now') as HTMLImageElement).src).toContain('data:image/jpeg');
  expect(screen.getByRole('tab', { name: 'Send and live view' }).getAttribute('data-state')).toBe('active');
});

it('asks the worker to read the site’s replies when a conversation is opened', async () => {
  mount(<WidgetBridgeInboxPage />);
  fireEvent.click(await screen.findByRole('button', { name: /example\.com/ }));
  await waitFor(() => expect(state.request).toHaveBeenCalledWith('workspace-1', '/contacts/site-1/check', 'POST'));
  expect(await screen.findByText('Checking the site for a reply…')).toBeTruthy();
});

it('shows in the live view why a campaign waits and continues it automatically from there', async () => {
  const original = state.request.getMockImplementation()!;
  state.request.mockImplementation(async (...args: unknown[]) => {
    if (args[1] === '/live') return { frame: { live: false, contactId: null, url: null, step: null, capturedAt: null, image: null },
      campaign: { id: 'batch-9', status: 'paused', state: 'failures', review_version: 4, total: 20, done: 9, sent: 4, failed: 5,
        next_position: 10, next_url: 'https://next.example.com/', next_send_at: '2026-12-18T07:00:00Z', last_url: 'https://dead.example.com/', last_error: 'widget_offline' } };
    return original(...args);
  });
  mount(<WidgetBridgeSettingsPanel workspaceId="workspace-1" slug="admin" />);
  const tab = await screen.findByRole('tab', { name: 'Send and live view' });
  fireEvent.mouseDown(tab, { button: 0 }); fireEvent.click(tab);
  expect(await screen.findByText(/5 sites in a row failed/)).toBeTruthy();
  expect(screen.getByText('https://next.example.com/')).toBeTruthy();
  const live = screen.getByText(/5 sites in a row failed/).closest('div')!;
  fireEvent.click(within(live).getByRole('button', { name: 'Continue automatically to the end' }));
  await waitFor(() => expect(state.request).toHaveBeenCalledWith('workspace-1', '/batches/batch-9/continue', 'POST', { reviewVersion: 4, auto: true }));
});
