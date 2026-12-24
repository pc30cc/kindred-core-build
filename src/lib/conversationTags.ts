/**
 * A conversation's tag as people read it. Tags are the team's own words,
 * except the few the server puts on a conversation itself, which are codes.
 */
const SERVER_TAGS: Record<string, string> = {
  offline: 'inbox.tagOffline',
  over_quota: 'inbox.tagOverQuota',
};

export function tagLabel(tag: string, t: (key: string) => string): string {
  return Object.prototype.hasOwnProperty.call(SERVER_TAGS, tag) ? t(SERVER_TAGS[tag]) : tag;
}
