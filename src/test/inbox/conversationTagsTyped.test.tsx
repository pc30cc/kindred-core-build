/** A conversation's tags as the operator types them: a comma or semicolon of either keyboard stands between two. */
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/components/inbox/ConversationAssignee', () => ({ ConversationAssignee: () => null }));

import { ConversationActionPanel } from '@/components/inbox/ConversationActionPanel';

it('adds every tag typed, once, without its comma', () => {
  const onMutate = vi.fn();
  render(
    <ConversationActionPanel
      {...({ conversationId: 'c', workspaceId: 'w', status: 'open', priority: 'normal', assignedTo: null, viewerId: 'u', viewerRole: 'owner' } as object as Parameters<typeof ConversationActionPanel>[0])}
      tags={['vip']} onAssign={() => undefined} onMutate={onMutate} isPending={false} t={(k: string) => k} dir="rtl" locale="fa"
    />,
  );
  const input = screen.getByPlaceholderText('inbox.addTag') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'عمده، VIP؛ New' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onMutate.mock.calls).toEqual([[{ tags: ['vip', 'عمده', 'new'] }]]);
  expect(input.value).toBe('');
  // Nothing new in it: nothing is saved.
  fireEvent.change(input, { target: { value: 'vip،' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onMutate).toHaveBeenCalledTimes(1);
});
