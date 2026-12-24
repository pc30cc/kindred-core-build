/**
 * The operators' API writes a sentence as the body of a message that is
 * nothing but files that did not come, for the apps that show text only. In
 * the web panel, which draws those files itself, the body is the empty one
 * that is stored: a quote, a copy or a search never holds the sentence.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { conversationsApi } from '@/lib/conversations-api';

const answer = (json: unknown) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(json), { status: 200 }));
afterEach(() => { vi.unstubAllGlobals(); });

const missing_files = [{ name: 'report.docx', kind: 'file', reason: 'kind', limit_mb: null }];
const notice = { id: 'm1', body: 'The file “report.docx” did not arrive', body_is_notice: true, missing_files };
const words = { id: 'm2', body: 'See this', missing_files };

describe('a sentence in place of a body', () => {
  it('is left out of the thread, the list and one conversation; words are kept', async () => {
    answer({ messages: [notice, words] });
    expect((await conversationsApi.getMessages('c-1')).messages).toEqual([{ ...notice, body: '' }, words]);
    answer({ conversations: [{ id: 'c-1', last_message: notice }, { id: 'c-2', last_message: words }, { id: 'c-3', last_message: null }] });
    expect((await conversationsApi.list({ workspace_id: 'ws' })).conversations)
      .toEqual([{ id: 'c-1', last_message: { ...notice, body: '' } }, { id: 'c-2', last_message: words }, { id: 'c-3', last_message: null }]);
    answer({ conversation: { id: 'c-1', last_message: notice } });
    expect((await conversationsApi.getConversation('ws', 'c-1')).conversation).toMatchObject({ last_message: { body: '', missing_files } });
  });
});
