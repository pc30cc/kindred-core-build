/**
 * A saved reply reads the same in every app. The Electron app keeps its own
 * copy of the web's rules (`windows/src/renderer/src/lib/canned.ts`), so both
 * copies are asked the same questions here; the native apps' suites carry the
 * same cases (`CannedTextTest`, `CannedTextTests`).
 */
import { describe, expect, it } from 'vitest';
import { interpolate as web, unresolvedPlaceholders as webLeftover } from '@/components/canned-responses/interpolation';
import { interpolate as desktop, unresolvedPlaceholders as desktopLeftover } from '../../../windows/src/renderer/src/lib/canned';

const agent = { name: 'Sara Karimi', email: 'sara@acme.test' };
const people = [
  { name: null, email: null },
  { name: '  ', email: '' },
  { name: 'Ali', email: 'ali@x.test' },
];
const bodies = [
  'Hi {{contact.name}}, thanks for writing!',
  'سلام {{contact.name}}، ممنون که پیام دادید!',
  'Dear {{ contact.name }} team',
  '{{contact.name}} welcome to {{workspace.name}}',
  'Thanks,\n{{contact.name}} \nAcme',
  'Bye {{contact.name}}{{contact.email}}',
  'Hi {{contact.name|default:"there"}}, {{contact.email}}',
  "سلام {{ Contact.Name | fallback: 'دوست عزیز' }}، خوش آمدید",
  '— {{agent.first_name}} ({{agent.email}})',
  'Hi {{contact.nmae}}, {{order.id}} {{name}}',
];

describe('saved replies in the Electron app', () => {
  it('leaves a missing name out, takes a default, and fills the rest', () => {
    const anonymous = { workspaceName: 'Acme', agentName: agent.name, agentEmail: agent.email };
    expect(desktop(bodies[0], anonymous)).toBe('Hi, thanks for writing!');
    expect(desktop(bodies[6], anonymous)).toBe('Hi there,');
    expect(desktop(bodies[7], anonymous)).toBe('سلام دوست عزیز، خوش آمدید');
  });

  it('does not greet with the word an older anonymous contact was called', () => {
    expect(desktop('Hi {{contact.name}}, thanks', { contactName: 'Visitor ' })).toBe('Hi, thanks');
    expect(desktop('Hi {{contact.name|default:"there"}}', { contactName: 'Visitor' })).toBe('Hi there');
  });

  it('reads as it does on the web, whoever the visitor is', () => {
    for (const contact of people) {
      for (const body of bodies) {
        const expected = web(body, { contact, workspace: { name: 'Acme' }, agent });
        const text = desktop(body, {
          contactName: contact.name, contactEmail: contact.email,
          workspaceName: 'Acme', agentName: agent.name, agentEmail: agent.email,
        });
        expect(text).toBe(expected);
        expect(desktopLeftover(text)).toEqual(webLeftover(expected));
      }
    }
    expect(desktopLeftover('Hi {{contact.nmae}} {{contact.nmae}} {{order.id}}')).toEqual(['{{contact.nmae}}']);
  });
});
