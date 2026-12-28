/** What a visitor answered, for the operator (FormAnswersCard), and a form sent into a chat (SendFormMenu, useSendMessage). */
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { widgetFormsEn as W, widgetFormsFa } from '@/i18n/widgetForms';
import { FormAnswersCard } from '@/features/widgetForms/FormAnswersCard';
import { SendFormMenu } from '@/features/widgetForms/SendFormMenu';
import { formErrorWords, isFormError } from '@/features/widgetForms/words';
import { useSendMessage } from '@/hooks/useConversations';
import type { FormSubmission } from '@/lib/widget-forms-api';
import { F1, WS, aForm, sent, server, show, fakeServer } from './harness';

const opened = vi.hoisted(() => [] as unknown[][]);
vi.mock('@/lib/mediaObjectUrl', async (original) => ({ ...await original<object>(), openAuthedAttachment: async (...args: unknown[]) => { opened.push(args); return true; } }));

fakeServer();
const C = '22222222-2222-4222-8222-222222222222';
const submission = (patch: Partial<FormSubmission> = {}): FormSubmission => ({
  id: 's1', form_id: F1, form_name: 'Return request', placement: 'chat', language: 'de', revision: 1, conversation_id: C, message_id: 'm1',
  answers: [
    { field: 'aaaaaaaa', type: 'short_text', label: 'Order number', value: 'A-12' },
    { field: 'bbbbbbbb', type: 'date', label: 'Bought on', value: '2026-03-21' },
    { field: 'cccccccc', type: 'checkbox', label: 'Opened', value: true },
    { field: 'dddddddd', type: 'multi_select', label: 'Reasons', value: ['o1aaaa', 'o2aaaa'], chosen: ['Broken', 'Too small'] },
    { field: 'eeeeeeee', type: 'contact_preference', label: 'Reach me', value: 'phone' },
  ],
  created_at: '2026-12-26T10:00:00.000Z', updated_at: '2026-12-26T10:00:00.000Z', ...patch,
});
const card = () => document.querySelector<HTMLElement>('[data-form-answers]');
const answers = () => Object.fromEntries(Array.from(card()!.querySelectorAll('dl > div')).map((row) => [row.querySelector('dt')!.textContent, row.querySelector('dd')!.textContent]));

describe('the answers card', () => {
  it('shows each answer in the operator’s language, with what was chosen in words', async () => {
    server.submissions = [submission()];
    show(<FormAnswersCard workspaceId={WS} conversationId={C} />);
    await waitFor(() => expect(card()).not.toBeNull());
    expect(sent('GET', '/submissions')[0].url).toContain(`conversation_id=${C}`);
    expect(answers()).toMatchObject({ 'Order number': 'A-12', Opened: 'Yes', Reasons: 'Broken, Too small', 'Reach me': 'By phone' });
    expect(answers()['Bought on']).toContain('2026');
    expect(within(card()!).queryByText(W.answers.changed)).toBeNull();
  });

  it('in Persian the day is the Jalali one', async () => {
    server.submissions = [submission({ placement: 'prechat', form_name: 'x' })];
    show(<FormAnswersCard workspaceId={WS} contactId="c1" />, 'fa');
    await waitFor(() => expect(card()?.textContent).toContain(widgetFormsFa.prechat.name));
    // The first day of the Persian year 1405.
    expect(answers()['Bought on']).toMatch(/۱۴۰۵|1405/);
    expect(answers().Opened).toBe('بله');
  });

  it('marks what the visitor changed, and gives the file only while it is there', async () => {
    const file = { field: 'ffffffff', type: 'attachment' as const, label: 'Receipt', value: '33333333-3333-4333-8333-333333333333' };
    server.submissions = [
      submission({ id: 's1', revision: 2, updated_at: '2026-12-26T11:00:00.000Z', answers: [file], attachment: { id: 'att1', file_name: 'receipt.pdf', status: 'attached' } }),
      submission({ id: 's2', answers: [file], attachment: null }),
    ];
    show(<FormAnswersCard workspaceId={WS} conversationId={C} />);
    await waitFor(() => expect(card()).not.toBeNull());
    expect(within(document.querySelector<HTMLElement>('[data-submission="s1"]')!).getByText(W.answers.changed)).toBeTruthy();
    expect(within(document.querySelector<HTMLElement>('[data-submission="s2"]')!).getByText(W.answers.fileGone)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /receipt\.pdf/ })); });
    expect(opened).toEqual([[expect.stringContaining('/api/conversation-attachments/att1/file'), 'receipt.pdf']]);
  });

  it('brings older ones by the page, and is read again when the thread gets another', async () => {
    server.submissions = Array.from({ length: 51 }, (_, i) => submission({ id: `s${i}`, created_at: new Date(Date.UTC(2026, 11, 26) - i * 60_000).toISOString() }));
    const view = show(<Reread token="a" />);
    await waitFor(() => expect(document.querySelectorAll('[data-submission]')).toHaveLength(50));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: W.answers.older })); });
    await waitFor(() => expect(document.querySelectorAll('[data-submission]')).toHaveLength(51));
    expect(screen.queryByRole('button', { name: W.answers.older })).toBeNull();
    const reads = sent('GET', '/submissions').length;
    await act(async () => { fireEvent.click(view.getByText('another')); });
    await waitFor(() => expect(sent('GET', '/submissions').length).toBeGreaterThan(reads));
  });

  it('is not there without answers, for a member who may not read them, or before the migration; a failure can be tried again', async () => {
    for (const status of [200, 404, 409]) {
      if (status !== 200) server.refuse = { match: /submissions/, status, body: { error: 'x' } };
      const view = show(<FormAnswersCard workspaceId={WS} conversationId={C} />);
      await waitFor(() => expect(sent('GET', '/submissions').length).toBeGreaterThan(0));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(card()).toBeNull();
      view.unmount();
      server.requests = [];
    }
    server.submissions = [submission()];
    server.refuse = { match: /submissions/, status: 400, body: { error: 'x' } };
    show(<FormAnswersCard workspaceId={WS} conversationId={C} />);
    await waitFor(() => expect(screen.getByText(W.answers.loadFailed)).toBeTruthy());
    await act(async () => { fireEvent.click(within(card()!).getByRole('button')); });
    await waitFor(() => expect(answers()['Order number']).toBe('A-12'));
  });
});

function Reread({ token }: { token: string }) {
  const [now, set] = useState(token);
  return <><button type="button" onClick={() => set('b')}>another</button><FormAnswersCard workspaceId={WS} conversationId={C} refreshToken={now} /></>;
}

describe('sending a form', () => {
  const failures: unknown[] = [];
  /** The plan is kept per workspace: another one is asked for afresh. */
  function Composer({ workspaceId = WS }: { workspaceId?: string }) {
    const send = useSendMessage();
    return (
      <SendFormMenu
        workspaceId={workspaceId} conversationId={C} disabled={false}
        onSend={(form, clientMessageId) => send.mutateAsync({ workspaceId: WS, conversationId: C, body: '', formId: form.id, clientMessageId, onFailed: (e) => failures.push(e) }).then(() => true, () => false)}
      />
    );
  }
  const button = () => screen.queryByRole('button', { name: W.send.button });
  async function choose() {
    fireEvent.keyDown(button()!, { key: 'Enter' });
    await waitFor(() => expect(document.querySelector('[data-send-form-id]')).not.toBeNull());
    await act(async () => { fireEvent.click(document.querySelector('[data-send-form-id]')!); });
  }

  it('offers only the chat forms that are on, and sends one in place of text and file; the same key until it went out', async () => {
    server.forms = [aForm(), aForm({ id: 'off', name: 'Off', enabled: false }), aForm({ id: 'pre', placement: 'prechat', name: 'Pre' })];
    show(<Composer />);
    await waitFor(() => expect(button()).not.toBeNull());
    server.refuse = { match: /send-message/, status: 404, body: { error: 'form_not_found' } };
    await choose();
    await waitFor(() => expect(failures).toHaveLength(1));
    expect(isFormError(failures[0])).toBe(true);
    expect(formErrorWords((key) => key as string, failures[0])).toBe('widgetForms.errors.form_not_found');
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    server.refuse = { match: /send-message/, status: 200, body: { ok: true } };
    fireEvent.keyDown(button()!, { key: 'Enter' });
    await waitFor(() => expect(Array.from(document.querySelectorAll('[data-send-form-id]')).map((el) => el.textContent)).toEqual(['Return request']));
    await act(async () => { fireEvent.click(document.querySelector('[data-send-form-id]')!); });
    await waitFor(() => expect(sent('POST', '/send-message')).toHaveLength(2));
    const [first, second] = sent('POST', '/send-message').map((r) => r.body!);
    expect(first).toMatchObject({ workspace_id: WS, conversation_id: C, form_id: F1 });
    expect(first).not.toHaveProperty('body');
    expect(first).not.toHaveProperty('attachment_id');
    expect(second.client_message_id).toBe(first.client_message_id);
  });

  it('is not offered without the plan or without a form that is on, and asks for none then', async () => {
    server.plan = false;
    server.forms = [aForm()];
    const view = show(<Composer workspaceId="66666666-6666-4666-8666-666666666666" />);
    await waitFor(() => expect(sent('GET', '/effective').length).toBeGreaterThan(0));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(button()).toBeNull();
    expect(sent('GET', '/api/widget-forms')).toEqual([]);
    view.unmount();
    server.plan = true;
    server.forms = [aForm({ enabled: false })];
    show(<Composer />);
    await waitFor(() => expect(sent('GET', '/api/widget-forms').length).toBeGreaterThan(0));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(button()).toBeNull();
  });
});
