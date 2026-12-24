/**
 * Who has an Inbox is `shared/chatRoles.ts` alone. The Mac app cannot import
 * it, so it carries its own copy of the list (`WorkspacePlan.inboxRoles`):
 * this holds the copy to the shared one, so a role that gains or loses the
 * Inbox fails here until the app follows. What the app does with it is tested
 * in its own suite (macos/Tests/InboxAccessTests.swift).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INBOX_ROLES } from '../../../shared/chatRoles';

describe("the Mac app's Inbox roles", () => {
  it('are the shared ones', () => {
    const swift = readFileSync(join(process.cwd(), 'macos/Webyar/Core/Api/WorkspacePlan.swift'), 'utf8');
    const list = swift.match(/static let inboxRoles: Set<String> = \[([^\]]*)\]/)?.[1] ?? '';
    const roles = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect([...roles].sort()).toEqual([...INBOX_ROLES].sort());
  });
});
