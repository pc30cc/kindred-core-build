import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../../../server/config.js';
import { createCountingSupabase } from './helpers/countingSupabase';
vi.mock('../../../server/services/geo/index.js', () => ({ resolveVisitorGeo: async () => ({}) }));
import { syncStoreContact } from '../../../server/services/commerce/storeContact.js';
import { metadataWithoutRemoved } from '../../../server/services/widget/claimedIdentity.js';

describe('verified OpenCart customer contact', () => {
  const customer = { connectionId: 'conn', installationId: 'inst', customerId: '7', linkedCustomerId: null, freshVisitorOnSwitch: true };
  const identity = { name: 'سارا محمدی', email: 'sara@example.test', phone: '+90 555 123 4567' };
  function setup(extra = {}) {
    const fake = createCountingSupabase({ contacts: [{ id: 'contact', workspace_id: 'ws', visitor_code: 'ABCD',
      name: null, email: null, phone: null, metadata: { visitor_id: 'visitor', anonymous: true, keep: 'yes' }, ...extra }] });
    const sync = () => syncStoreContact({} as ServerConfig, fake.client as unknown as SupabaseClient, 'ws', 'visitor', identity, customer);
    return { fake, sync };
  }
  it('upgrades the existing guest and calls the conversation/session merge', async () => {
    const { fake, sync } = setup();
    await sync();
    expect(fake.db.contacts).toHaveLength(1);
    expect(fake.db.contacts[0]).toMatchObject({ id: 'contact', name: identity.name, email: identity.email,
      phone: '+905551234567', metadata: { anonymous: false, keep: 'yes', visitor_id: 'visitor', 'store_customer:inst': '7',
        unverified_email: identity.email, unverified_phone: '+905551234567' } });
    expect(fake.counts['rpc:merge_visitor_into_contact'].rpc).toBe(1);
    fake.reset();
    await sync();
    expect(fake.total().update).toBe(0);
    expect(fake.total().rpc).toBe(0);
  });
  it('what the team took off the contact does not come back with the next page', async () => {
    const { fake, sync } = setup();
    await sync();
    const contact = fake.db.contacts[0] as { email: string | null; phone: string | null; metadata: Record<string, unknown> };
    contact.metadata = metadataWithoutRemoved(contact, metadataWithoutRemoved(contact, contact.metadata, 'email'), 'phone');
    Object.assign(contact, { email: null, phone: null });
    const emptied = structuredClone(contact);
    fake.reset();
    await sync();
    expect(fake.total().update).toBe(0);
    // Nor when the store has something else to write.
    contact.metadata = { ...contact.metadata, anonymous: true };
    await sync();
    expect(fake.db.contacts[0]).toEqual({ ...emptied, updated_at: expect.anything() });
  });
  it('does not merge another signed-in account into the previous customer', async () => {
    const { fake, sync } = setup({ email: 'other@example.test', name: 'Other', metadata: { visitor_id: 'visitor', 'store_customer:inst': '8' } });
    await expect(sync()).rejects.toMatchObject({ code: 'identity_expired' });
    expect(fake.total().update).toBe(0);
    expect(fake.total().rpc).toBe(0);
  });
});
