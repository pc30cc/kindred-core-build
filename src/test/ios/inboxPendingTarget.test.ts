/**
 * The iPhone's Inbox opens what a tapped notification was about, in a task
 * SwiftUI starts again whenever `pendingOpenKey` changes — and taking the
 * target changes it, which cancels the task that took it. So the target is
 * taken only once its screen is known: nothing may be waited for between
 * taking it and opening it, or a conversation that has to be asked for from
 * the server never opens.
 *
 * There is no Xcode here: the order is read from the source.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const source = readFileSync(
  join(process.cwd(), 'ios', 'Webyar', 'Sources', 'Features', 'Inbox', 'InboxView.swift'), 'utf8',
).replace(/\/\/.*$/gm, '');

function body(signature: string): string {
  const start = source.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf('\n    }\n', start));
}

describe('a tapped notification in the iPhone Inbox', () => {
  const open = body('private func openPendingTarget() async');

  it('runs again when the target changes, so taking it ends the running task', () => {
    expect(source).toMatch(/\.task\(id: pendingOpenKey\)/);
    expect(body('private var pendingOpenKey: String')).toContain('push.pendingOpen?.key');
  });

  it('waits for nothing between taking the target and opening its screen', () => {
    const steps = [...open.matchAll(/\bawait\b|\btake(?:PendingOpen\(\)|\(target\))|path\.append/g)].map((m) => m[0]);
    // The workspace list (in a task, so twice), the conversation, the colleague.
    expect(steps.filter((s) => s === 'await').length).toBe(4);
    expect(steps.filter((s) => s === 'path.append').length).toBeGreaterThanOrEqual(3);
    let taken = false;
    for (const step of steps) {
      if (step.startsWith('take')) taken = true;
      else if (step === 'await') taken = false;
      else expect(taken, 'a screen opened with its target still pending').toBe(true);
    }
    // Every lookup is followed by the take of its own branch, never preceded by one.
    const first = open.slice(open.indexOf('case .conversation(_, let conversationID)'));
    expect(first.search(/\bawait\b/)).toBeLessThan(first.search(/guard take\(target\)/));
    const second = open.slice(open.indexOf('case .colleague(_, let peerID)'));
    expect(second.search(/\bawait\b/)).toBeLessThan(second.search(/guard take\(target\)/));
  });

  it('drops a workspace that is not on the list only after the server was asked', () => {
    const missing = open.slice(open.indexOf('appState.selectedWorkspace?.id != target.workspaceID'), open.indexOf('guard content.isSettled'));
    const at = (part: string) => {
      const index = missing.indexOf(part);
      expect(index, part).toBeGreaterThan(-1);
      return index;
    };
    // One it knows is selected, saved copy or not; the saved copy is never the last word.
    expect(at('appState.select(workspace)')).toBeLessThan(at('guard appState.workspacesConfirmed else { return }'));
    expect(at('guard appState.workspacesConfirmed else { return }')).toBeLessThan(at('loadWorkspaces()'));
    // Not in the running task, which the list's arrival cancels.
    at('Task { await appState.loadWorkspaces() }.value');
    expect(at('loadWorkspaces()')).toBeLessThan(at('take(target)'));
    expect(missing).not.toContain('takePendingOpen');
    // And it runs again when the list names other workspaces, or is confirmed.
    const key = body('private var pendingOpenKey: String');
    expect(key).toContain('appState.workspaces.map(\\.id)');
    expect(key).toContain('appState.workspacesConfirmed');
  });

  it('leaves the target for the next run when this one was cancelled or overtaken', () => {
    const take = body('private func take(_ target: PushTarget) -> Bool');
    expect(take).toContain('!Task.isCancelled');
    expect(take).toContain('push.pendingOpen == target');
    expect(take).not.toContain('await');
  });
});
