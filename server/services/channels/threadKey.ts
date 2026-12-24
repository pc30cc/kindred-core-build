/**
 * How the conversation of a messenger chat is found again: the provider, the
 * connected account and the chat's id there, stored as
 * `conversations.metadata.channel_thread_key`. One definition for whoever
 * writes it and whoever looks a conversation up by it.
 */
export function channelThreadKey(provider: string, integrationId: string, externalChatId: string): string {
  return `${provider}:${integrationId}:${externalChatId}`;
}
