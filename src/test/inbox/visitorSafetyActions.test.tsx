// @vitest-environment jsdom
/** Block, unblock and report from the conversation's details (docs/VISITOR_BLOCKS.md). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ block: vi.fn(), unblock: vi.fn(), report: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/lib/visitor-blocks-api', () => ({ visitorBlocksApi: api }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'fa' }) }));

import { VisitorSafetyActions } from '@/components/inbox/VisitorSafetyActions';

const onChanged = vi.fn();
const show = (blocked = false) => render(<VisitorSafetyActions workspaceId="w" conversationId="c" blocked={blocked} onMoving={() => {}} onChanged={onChanged} />);
const press = (name: string, last = false) => {
  const found = screen.getAllByRole('button', { name });
  fireEvent.click(found[last ? found.length - 1 : 0]);
};

describe('what an operator can do about a visitor', () => {
  beforeEach(() => { for (const f of Object.values(api)) f.mockReset().mockResolvedValue({ ok: true }); toast.mockReset(); onChanged.mockReset(); });
  afterEach(cleanup);

  it('asks before a block, and leaves the address alone', async () => {
    show();
    press('visitorBlocks.block');
    expect(api.block).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox').getAttribute('aria-checked')).toBe('false');
    press('visitorBlocks.block', true);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(api.block).toHaveBeenCalledWith({ workspace_id: 'w', conversation_id: 'c', with_ip: false });
  });

  it('blocks the address too when it is ticked', async () => {
    show();
    press('visitorBlocks.block');
    fireEvent.click(screen.getByRole('checkbox'));
    press('visitorBlocks.block', true);
    await waitFor(() => expect(api.block).toHaveBeenCalledWith(expect.objectContaining({ with_ip: true })));
  });

  it('lets a blocked visitor back in', async () => {
    show(true);
    expect(screen.queryByRole('button', { name: 'visitorBlocks.block' })).toBeNull();
    press('visitorBlocks.unblock');
    await waitFor(() => expect(api.unblock).toHaveBeenCalledWith({ workspace_id: 'w', conversation_id: 'c' }));
  });

  it('sends the reason and the words, and says why when support is off', async () => {
    api.report.mockRejectedValueOnce(new Error('support_disabled'));
    show();
    press('visitorBlocks.report');
    fireEvent.click(screen.getByLabelText('visitorBlocks.reasons.threat'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' They will come here. ' } });
    press('visitorBlocks.sendReport');
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'visitorBlocks.reportUnavailable' })));
    // The words are still there to be sent again.
    press('visitorBlocks.sendReport');
    await waitFor(() => expect(api.report).toHaveBeenCalledTimes(2));
    expect(api.report).toHaveBeenLastCalledWith({ workspace_id: 'w', conversation_id: 'c', reason: 'threat', note: 'They will come here.', locale: 'fa' });
  });
});
