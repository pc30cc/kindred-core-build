/**
 * The call widget's two forms and the visitor they already know.
 *
 *  - A returning visitor skips the pre-call form only when nothing required
 *    is missing: a field their saved contact cannot answer (the workspace's
 *    own, or a contact detail they never gave) opens it and is drawn there,
 *    next to the saved contact.
 *  - A callback asks a returning visitor for a way to reach them when the
 *    platform wants one and their contact has none (the server's rule).
 *  - An e-mail that is not one stops at the form, on its field, before any
 *    request; the server's own check (zod's) decides what is one. Another
 *    refusal of what was typed leads back to the form, not to a dead end.
 *  - The consent to a recording is given for one call: the next call asks again.
 *  - A callback request is sent once, and its answer belongs to its own form:
 *    a visitor who went on to something else stays there.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it } from 'vitest';
import { closeCallWidgets, fakeApi, mountCallWidget, settle, type ApiAnswer, type ApiRequest, type Engine, type Locale, type Mounted, type MountOptions } from './mountCallWidget';

type Dict = Record<string, unknown>;
afterEach(() => { closeCallWidgets(); });

const QUEUED: ApiAnswer = { body: { status: 'queued', call_id: 'c1', session: 'S1', queue_position: 1 } };

function page(bootstrap: Dict, opts: MountOptions & { answer?: (req: ApiRequest) => ApiAnswer | Promise<ApiAnswer> | undefined } = {}) {
  const api = fakeApi((req) => {
    const own = opts.answer?.(req);
    if (own !== undefined) return own;
    if (req.path.endsWith('/calls/request')) return QUEUED;
    if (req.path.endsWith('/status')) return { body: { call: { state: 'pending' }, position: 1 } };
    if (req.path.endsWith('/callbacks/request')) return { body: { ok: true, callback_id: 'cb-1' } };
    return undefined;
  });
  const m = mountCallWidget({ locale: 'en', ...opts, fetch: api.fetch, bootstrap });
  m.open();
  const sent = (tail: string) => api.requests.filter((r) => r.method === 'POST' && r.path.endsWith(tail));
  const type = (input: Element | null, value: string) => {
    (input as HTMLInputElement).value = value;
    input!.dispatchEvent(new m.win.Event('input', { bubbles: true }));
  };
  /** The shown screen's field with this label. */
  const byLabel = (label: string) => {
    const lab = [...m.screen()!.querySelectorAll('label')].find((l) => (l.textContent || '').replace(/[\s*]+$/, '') === label);
    return lab ? m.shadow.getElementById(lab.getAttribute('for')!) as HTMLInputElement : null;
  };
  const submit = async () => {
    m.screen()!.querySelector('form')!.dispatchEvent(new m.win.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
  };
  return { m, api, c: m.ctrl as unknown as Engine, sent, type, byLabel, submit };
}

const ALI = { id: 'k1', name: 'Ali Rezaei', email: 'ali@example.com', phone: null };
const form = (schema: Dict[]) => ({ pre_call_form_enabled: true, pre_call_form_schema: schema });
const NAME = { id: 'name', type: 'text', label: 'Full name', required: true };
const EMAIL = { id: 'email', type: 'email', label: 'Email' };
const PHONE = { id: 'phone', type: 'tel', label: 'Phone', required: true };
const ORDER = { id: 'field_order', type: 'text', label: 'Order number', required: true };

describe('a returning visitor and the pre-call form', () => {
  it('the workspace\'s own required field opens it; filled in, the call goes out', async () => {
    const p = page({ config: form([NAME, ORDER]), visitor: { contact: ALI } });
    p.m.click('[data-action="voice"]');
    await settle();
    expect(p.c.state).toBe('pre_call_form');
    expect(p.c.error).toBeNull();
    expect(p.m.q('[data-screen="precall"] .known b')!.textContent).toBe('Ali Rezaei');
    expect(p.byLabel('Full name')).toBeNull();
    p.type(p.byLabel('Order number'), '1042');
    await p.submit();
    expect(p.c.state).toBe('queue_waiting');
    expect(p.sent('/calls/request')[0].body).toMatchObject({ visitor_name: 'Ali Rezaei', form_data: { field_order: '1042' } });
  });

  it('a required contact detail they never gave is drawn beside the saved contact, and stays while it is typed', async () => {
    const p = page({ config: form([NAME, EMAIL, PHONE]), visitor: { contact: ALI } });
    p.m.click('[data-action="voice"]');
    expect(p.m.screenId()).toBe('precall');
    expect(p.m.q('[data-screen="precall"] .known')).not.toBeNull();
    expect(p.byLabel('Email')).toBeNull();
    await p.submit();
    expect(p.c.error).toBe('Phone: Required');
    expect(p.byLabel('Phone')!.getAttribute('aria-invalid')).toBe('true');
    p.type(p.byLabel('Phone'), '0912');
    p.c.render();
    expect(p.byLabel('Phone')).not.toBeNull();
    await p.submit();
    expect(p.sent('/calls/request')[0].body).toMatchObject({ visitor_phone: '0912' });
  });

  it('nothing missing: the call starts at once, as before', async () => {
    const p = page({ config: form([NAME, EMAIL, { id: 'field_note', type: 'text', label: 'Note' }]), visitor: { contact: ALI } });
    p.m.click('[data-action="voice"]');
    await settle();
    expect(p.c.state).toBe('queue_waiting');
    expect(p.sent('/calls/request')).toHaveLength(1);
  });
});

describe('a returning visitor and the callback form', () => {
  const policy = { callback_policy: { require_contact: true } };

  it('a contact with no e-mail and no phone: the fields are there, and one is asked for before sending', async () => {
    const p = page({ ...policy, visitor: { contact: { id: 'k2', name: 'Sara', email: null, phone: null } } });
    p.c.openCallback();
    p.m.click('[data-action="continue"]');
    expect(p.m.q('[data-screen="callback"] .known')).toBeNull();
    expect(p.byLabel('Full name')!.value).toBe('Sara');
    await p.submit();
    expect(p.c.error).toBe(p.c.t('err_contact_required'));
    expect(p.sent('/callbacks/request')).toHaveLength(0);
    p.type(p.byLabel('Phone'), '09120000000');
    p.c.render();
    expect(p.byLabel('Phone')).not.toBeNull();
    await p.submit();
    expect(p.sent('/callbacks/request')[0].body).toMatchObject({ name: 'Sara', phone: '09120000000' });
    expect(p.m.screenId()).toBe('scheduled');
  });

  it('a contact with one of them keeps the saved contact\'s card', async () => {
    const p = page({ ...policy, visitor: { contact: ALI } });
    p.c.openCallback();
    p.m.click('[data-action="continue"]');
    expect(p.m.q('[data-screen="callback"] .known b')!.textContent).toBe('Ali Rezaei');
    await p.submit();
    expect(p.sent('/callbacks/request')[0].body).toMatchObject({ email: 'ali@example.com' });
  });
});

describe('an e-mail that is not one', () => {
  it.each(['sara@', 'sara@gmail', 'sara gmail.com', 'sara..k@example.com'])('pre-call form, %j: stays there, on its field, nothing sent', async (typed) => {
    const p = page({ config: form([NAME, EMAIL]) });
    p.m.click('[data-action="voice"]');
    p.type(p.byLabel('Full name'), 'Sara');
    p.type(p.byLabel('Email'), typed);
    await p.submit();
    expect(p.c.state).toBe('pre_call_form');
    expect(p.c.error).toBe('Please enter a valid email address.');
    expect(p.byLabel('Email')!.getAttribute('aria-invalid')).toBe('true');
    expect(p.byLabel('Full name')!.getAttribute('aria-invalid')).toBeNull();
    expect(p.sent('/calls/request')).toHaveLength(0);
    p.type(p.byLabel('Email'), 'sara@example.com');
    await p.submit();
    expect(p.c.state).toBe('queue_waiting');
    expect(p.sent('/calls/request')[0].body).toMatchObject({ visitor_email: 'sara@example.com' });
  });

  it('the built-in pre-call fields and the callback form too, in every language', async () => {
    for (const locale of ['fa', 'en', 'tr'] as Locale[]) {
      const p = page({ config: { pre_call_form_enabled: true } }, { locale });
      const text = p.c.t('err_email');
      expect(text).not.toBe('err_email');
      p.m.click('[data-action="voice"]');
      p.type(p.m.screen()!.querySelector('input[type="email"]'), 'sara@');
      await p.submit();
      expect(p.c.error).toBe(text);
      expect(p.m.screen()!.querySelector('input[type="email"]')!.getAttribute('aria-invalid')).toBe('true');

      // Leaving the form drops it: it never blocks the other way out.
      p.c.reset();
      expect(p.c.formData.email).toBe('');
      p.c.openCallback();
      p.m.click('[data-action="continue"]');
      p.type(p.m.screen()!.querySelector('input[type="email"]'), 'sara@gmail');
      await p.submit();
      expect(p.c.error).toBe(text);
      expect(p.c.errorKey).toBe('err_email');
      expect(p.m.screen()!.querySelector('input[type="email"]')!.getAttribute('aria-invalid')).toBe('true');
      expect(p.api.requests).toHaveLength(0);
    }
  });

  it('spaces around it are no mistake', async () => {
    const p = page({ config: form([NAME, EMAIL]) });
    p.m.click('[data-action="voice"]');
    Object.assign(p.c.formData, { name: 'Sara', email: ' sara@example.com ' });
    await p.submit();
    expect(p.sent('/calls/request')[0].body).toMatchObject({ visitor_email: 'sara@example.com' });
    p.c.reset();
    p.c.openCallback();
    p.c.formData.email = 'sara@example.com ';
    p.c.submitCallback();
    await settle();
    expect(p.sent('/callbacks/request')[0].body).toMatchObject({ email: 'sara@example.com' });
  });

  it('a saved contact whose e-mail is not one calls without it', async () => {
    const p = page({ config: form([]), visitor: { contact: { id: 'k3', name: 'Ali', email: 'n/a', phone: '0912' } } });
    p.m.click('[data-action="voice"]');
    await settle();
    expect(p.c.state).toBe('queue_waiting');
    expect(p.sent('/calls/request')[0].body).toMatchObject({ visitor_name: 'Ali', visitor_email: null, visitor_phone: '0912' });
  });
});

describe('what the server refuses of a form', () => {
  const refused = (req: ApiRequest): ApiAnswer | undefined => (req.path.endsWith('/calls/request') ? { status: 400, body: { error: 'invalid_body' } } : undefined);

  it('leads back to the pre-call form with the widget\'s own sentence', async () => {
    const p = page({ config: form([NAME]) }, { answer: refused });
    p.m.click('[data-action="voice"]');
    p.type(p.byLabel('Full name'), 'Sara');
    await p.submit();
    expect(p.c.state).toBe('pre_call_form');
    expect(p.c.error).toBe(p.c.t('err_failed_start'));
    expect(p.byLabel('Full name')!.value).toBe('Sara');
  });

  it('without a form to go back to: the error screen', async () => {
    const p = page({}, { answer: refused });
    p.m.click('[data-action="voice"]');
    await settle();
    expect(p.c.state).toBe('error');
  });

  it('the fields take no more than the server does', () => {
    const p = page({ config: { pre_call_form_enabled: true } });
    p.m.click('[data-action="voice"]');
    expect([...p.m.screen()!.querySelectorAll('input')].map((i) => i.getAttribute('maxlength'))).toEqual(['120', '200', '40', '500']);
    p.c.openCallback();
    p.m.click('[data-action="continue"]');
    expect(p.m.screen()!.querySelector('textarea')!.getAttribute('maxlength')).toBe('2000');
  });
});

describe('the consent to a recording', () => {
  const recorded = { recording: { effective_enabled: true, consent_required: true } };
  const box = (m: Mounted) => m.q('[data-screen="precall"] [role="switch"]')!;

  it('is for one call: the next one asks again, and is not sent without it', async () => {
    const p = page(recorded);
    p.m.click('[data-action="voice"]');
    expect(p.c.state).toBe('pre_call_form');
    box(p.m).click();
    expect(box(p.m).getAttribute('aria-checked')).toBe('true');
    await p.submit();
    expect(p.sent('/calls/request')[0].body).toMatchObject({ recording_consent: true });
    p.c.cancelCall();
    await settle();
    expect(p.c.state).toBe('online_available');

    p.m.click('[data-action="voice"]');
    expect(p.c.state).toBe('pre_call_form');
    expect(box(p.m).getAttribute('aria-checked')).toBe('false');
    await p.submit();
    expect(p.c.error).toBe(p.c.t('err_recording_required'));
    expect(p.sent('/calls/request')).toHaveLength(1);
  });

  it('stays given while the same call is corrected in its form', async () => {
    const p = page({ ...recorded, config: form([NAME]) });
    p.m.click('[data-action="voice"]');
    box(p.m).click();
    await p.submit();
    expect(p.c.error).toBe('Full name: Required');
    expect(box(p.m).getAttribute('aria-checked')).toBe('true');
  });
});

describe('a callback request on its way', () => {
  const AT = new Date(Date.now() + 86_400_000).toISOString();
  /** The form sent, its answer held back; `answer()` gives it. */
  async function sending(times = 1) {
    const waiting: Array<(a: ApiAnswer) => void> = [];
    const p = page({ callback_policy: { cooldown_seconds: 60 } }, {
      answer: (req) => (req.path.endsWith('/callbacks/request') ? new Promise<ApiAnswer>((r) => { waiting.push(r); }) : undefined),
    });
    p.c.openCallback();
    p.m.click('[data-action="continue"]');
    for (let i = 0; i < times; i++) await p.submit();
    const send = () => p.m.q('[data-screen="callback"] [data-action="submit"]')!;
    return { ...p, send, answer: async (a: ApiAnswer) => { for (const r of waiting.splice(0)) r(a); await settle(); } };
  }

  it('pressed again, it is sent once; the button shows it is on its way', async () => {
    const p = await sending(3);
    expect(p.sent('/callbacks/request')).toHaveLength(1);
    expect(p.send().getAttribute('aria-disabled')).toBe('true');
    await p.answer({ body: { ok: true, callback_id: 'cb-1' } });
    expect(p.m.screenId()).toBe('scheduled');
    expect(p.c.callbackId).toBe('cb-1');
  });

  it.each<[string, ApiAnswer]>([['refused', { status: 429, body: { error: 'too_fast' } }], ['no answer', 'network']])('%s: the form stays, and can be sent again', async (_name, failure) => {
    const p = await sending();
    await p.answer(failure);
    expect(p.m.screenId()).toBe('callback');
    expect(p.c.error).toBeTruthy();
    expect(p.send().getAttribute('aria-disabled')).toBeNull();
    await p.submit();
    expect(p.sent('/callbacks/request')).toHaveLength(2);
  });

  it('answered after the visitor went home and called: the call stays, the booking is kept', async () => {
    const p = await sending();
    p.c.reset();
    p.m.click('[data-action="voice"]');
    await settle();
    expect(p.c.state).toBe('queue_waiting');
    await p.answer({ body: { ok: true, callback_id: 'cb-1', scheduled_for: AT } });
    expect(p.c.state).toBe('queue_waiting');
    expect(p.c.callId).toBe('c1');
    expect(p.c.callbackId).toBeNull();
    // The server's wait between two requests counts all the same.
    expect(p.c.callbackCooldownUntil).toBeGreaterThan(Date.now());
  });

  it('a time booked stays on the launcher though its form was left', async () => {
    const p = await sending(0);
    Object.assign(p.c.formData, { callback_when: 'later', callback_scheduled_for: AT });
    await p.submit();
    p.c.reset();
    await p.answer({ body: { ok: true, callback_id: 'cb-1', scheduled_for: AT } });
    expect(p.c.state).toBe('online_available');
    expect(p.c.callbackBooking).toMatchObject({ callbackId: 'cb-1', scheduled_for: AT });
  });

  it('refused after the visitor left the form: nothing said on the screen they are on', async () => {
    const p = await sending();
    p.c.reset();
    await p.answer({ status: 500, body: { error: 'x' } });
    expect(p.c.state).toBe('online_available');
    expect(p.c.error).toBeNull();
  });
});
