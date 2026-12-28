/** The Inbox: a discount code sent into a chat (SendCouponMenu, useSendMessage), and what a message shows of the cards under it (ShopMessageNote). */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SendCouponMenu } from '@/features/widgetShop/SendCouponMenu';
import { ShopMessageNote } from '@/features/widgetShop/ShopMessageNote';
import { useSendableCoupons } from '@/features/widgetShop/useCoupons';
import { couponErrorWords, isCouponError, shopWords } from '@/features/widgetShop/words';
import { useSendMessage } from '@/hooks/useConversations';
import { widgetShopEn as W } from '@/i18n/widgetShop';
import { aCoupon, C1, fakeServer, sent, server, show, WS } from './harness';

fakeServer();
const C = '22222222-2222-4222-8222-222222222222';
const STORE = '77777777-7777-4777-8777-777777777777';

const failures: unknown[] = [];
function Composer({ on = true }: { on?: boolean }) {
  const send = useSendMessage();
  const { data } = useSendableCoupons(WS, on);
  return (
    <SendCouponMenu
      coupons={data} conversationId={C} disabled={false}
      onSend={(coupon, clientMessageId) => send.mutateAsync({ workspaceId: WS, conversationId: C, body: '', couponId: coupon.id, clientMessageId, onFailed: (e) => failures.push(e) }).then(() => true, () => false)}
    />
  );
}
const button = () => screen.queryByRole('button', { name: W.inbox.send });
const choose = async () => {
  fireEvent.keyDown(button()!, { key: 'Enter' });
  await waitFor(() => expect(document.querySelector('[data-send-coupon-id]')).not.toBeNull());
  await act(async () => { fireEvent.click(document.querySelector('[data-send-coupon-id]')!); });
};

describe('sending a discount code', () => {
  it('goes alone, without text or file, and with the same key until it went out', async () => {
    server.coupons = [aCoupon(), aCoupon({ id: 'off', title: 'Off', enabled: false })];
    show(<Composer />);
    await waitFor(() => expect(button()).not.toBeNull());
    server.refuse = { match: /send-message/, status: 409, body: { error: 'coupon_not_active' } };
    await choose();
    await waitFor(() => expect(failures).toHaveLength(1));
    expect(isCouponError(failures[0])).toBe(true);
    const t = ((key: string) => key) as unknown as Parameters<typeof shopWords>[0];
    expect(couponErrorWords(t, shopWords(t, 'en'), failures[0])).toBe('widgetShop.errors.coupon_not_active');
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    server.refuse = { match: /send-message/, status: 200, body: { ok: true } };
    fireEvent.keyDown(button()!, { key: 'Enter' });
    await waitFor(() => expect(document.querySelectorAll('[data-send-coupon-id]')).toHaveLength(1));
    await act(async () => { fireEvent.click(document.querySelector('[data-send-coupon-id]')!); });
    await waitFor(() => expect(sent('POST', '/send-message')).toHaveLength(2));
    const [first, second] = sent('POST', '/send-message').map((r) => r.body!);
    expect(first).toMatchObject({ workspace_id: WS, conversation_id: C, coupon_id: C1 });
    for (const other of ['body', 'attachment_id', 'form_id']) expect(first).not.toHaveProperty(other);
    expect(second.client_message_id).toBe(first.client_message_id);
  });

  it('one kept to a store names it', async () => {
    show(<SendCouponMenu coupons={[{ id: C1, title: 'Autumn', code: 'A1', ends_at: null, store: 'b.example' }, { id: C, title: 'Any', code: 'A2', ends_at: null, store: null }]} conversationId={C} disabled={false} onSend={async () => true} />);
    fireEvent.keyDown(button()!, { key: 'Enter' });
    await waitFor(() => expect(document.querySelectorAll('[data-send-coupon-id]')).toHaveLength(2));
    const [one, any] = document.querySelectorAll('[data-send-coupon-id]');
    expect(one.textContent).toContain(W.inbox.store.replace('{{store}}', '\u2068b.example\u2069'));
    expect(any.textContent).toBe('AnyA2');
  });

  it('is not there without a code to send, and asks for none without the plan', async () => {
    const view = show(<Composer />);
    await waitFor(() => expect(sent('GET', '/sendable')).toHaveLength(1));
    expect(button()).toBeNull();
    view.unmount();
    server.requests = [];
    server.coupons = [aCoupon()];
    show(<Composer on={false} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(button()).toBeNull();
    expect(server.requests).toEqual([]);
  });
});

describe('under a message', () => {
  const note = () => document.querySelector('[data-shop-note]');

  it('names the products of its cards, and reads nothing', () => {
    show(<ShopMessageNote coupons={undefined} metadata={{ shop: { v: 1, products: { connection_id: STORE, items: [{ id: '7', name: 'Blue shirt' }, { id: '8', name: 'کیف چرمی' }] } } }} />);
    expect(Array.from(note()!.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['Blue shirt', 'کیف چرمی']);
    expect(server.requests).toEqual([]);
  });

  it('names the coupon while it is known, else only that there was one', () => {
    const metadata = { shop: { v: 1, coupon: { id: C1 } } };
    const view = show(<ShopMessageNote metadata={metadata} coupons={[aCoupon()]} />);
    expect(note()!.textContent).toContain('Ten percent off');
    view.again(<ShopMessageNote metadata={metadata} coupons={undefined} />);
    expect(note()!.textContent).toBe(W.inbox.coupon);
  });

  it('is not there for any other message', () => {
    show(<><ShopMessageNote metadata={null} coupons={[]} /><ShopMessageNote metadata={{ shop: { v: 9, coupon: { id: C1 } } }} coupons={[]} /><ShopMessageNote metadata={{ source: 'inbox' }} coupons={[]} /></>);
    expect(note()).toBeNull();
  });
});
