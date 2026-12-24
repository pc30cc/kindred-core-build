/**
 * The line under a conversation in the Electron app's inbox. "You" is the
 * signed-in operator alone, as in the web panel, the phones
 * (`InboxScreenTest`) and the native desktop apps (`InboxTests`, `CoreTests`).
 */
import { describe, expect, it } from 'vitest';
import { installWebyar, answer, loadWindowsApp } from './windowsElectron';

installWebyar(() => answer({}));
const { inbox } = loadWindowsApp({ inbox: 'renderer/src/features/inbox/inboxStore.ts' });

const line = (message: Record<string, unknown>, language = 'en') =>
  inbox.conversationPreview(
    { id: 'c-1', workspace_id: 'w-1', status: 'open', contacts: { name: 'Ali' }, last_message: { body: '', ...message } },
    language,
    'u-1',
  );

describe('a file in the inbox list (Electron)', () => {
  it('is yours only when you sent it', () => {
    expect(line({ sender_type: 'agent', sender_id: 'u-1', sender_name: 'Me', attachment_kind: 'image' })).toBe('You sent a photo');
    expect(line({ sender_type: 'agent', sender_id: 'u-2', sender_name: 'Sara', attachment_kind: 'image' })).toBe('Sara sent a photo');
  });

  it('is a colleague’s, the AI’s or the visitor’s otherwise', () => {
    const colleague = { sender_type: 'agent', sender_id: 'u-2', sender_name: null, attachment_kind: 'image' };
    expect(line(colleague)).toBe('Colleague sent a photo');
    expect(line(colleague, 'fa')).toContain('همکار');
    expect(line(colleague, 'tr')).toContain('İş arkadaşı');
    expect(line({ sender_type: 'ai', sender_id: null, attachment_kind: 'file' })).toBe('AI sent a file');
    // The server names its own team only: a visitor's name is the contact's.
    expect(line({ sender_type: 'contact', sender_id: null, sender_name: null, attachment_kind: 'audio' })).toBe('Ali sent a voice message');
  });
});
