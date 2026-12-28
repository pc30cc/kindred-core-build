// @vitest-environment node
/** A message the server alone writes (a form, its answers, a flow's summary) cannot be claimed by what a client sends. */
import { describe, expect, it } from 'vitest';
import { sanitizeClientMessageMetadata } from '../../../server/services/channels/clientMessageMetadata.js';
import { FLOW_SUMMARY_KIND } from '../../../shared/widgetFlows';
import { FORM_ANSWERS_KIND, FORM_REQUEST_KIND } from '../../../shared/widgetForms';

describe('sanitizeClientMessageMetadata', () => {
  it.each([FLOW_SUMMARY_KIND, FORM_ANSWERS_KIND, FORM_REQUEST_KIND])('drops the kind %s and keeps the rest', (kind) => {
    expect(sanitizeClientMessageMetadata({ kind, note: 'x', client_message_id: 'y' })).toEqual({ note: 'x' });
    expect(sanitizeClientMessageMetadata({ kind: 'other' })).toEqual({ kind: 'other' });
  });
  it('drops the products or the coupon of a card: a visitor may not name one to read it or to try its cart', () => {
    expect(sanitizeClientMessageMetadata({ shop: { v: 1, coupon: { id: '22222222-2222-4222-8222-222222222222' } }, note: 'x' })).toEqual({ note: 'x' });
  });
});
