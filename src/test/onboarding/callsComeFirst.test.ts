// @vitest-environment node
/**
 * A call comes first (docs/operations/ONBOARDING_GUIDE.md): the guide steps
 * aside while a call rings or is on, and finds every call surface by its
 * mark, `data-call-surface` (a dialog or not: the Inbox's docked card is a
 * region, the Live Desk's console a plain box). Each must keep it on its
 * outer element, or a call could go on under the tour's dimmed page, which
 * catches every click (in the classic shell the call windows are drawn under
 * the guide's layer). The windows keep their dialog roles too.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

/** The opening tag that carries `marker`. */
function tagWith(file: string, marker: string): string {
  const text = source(file);
  const at = text.indexOf(marker);
  expect(at, `${marker} in ${file}`).toBeGreaterThan(-1);
  const open = text.lastIndexOf('<', at);
  const close = text.indexOf('>', at);
  return text.slice(open, close);
}

describe('the call surfaces the guide steps aside for', () => {
  it("the colleague call's ringing card and its window", () => {
    const ringing = tagWith('src/features/teamCalls/TeamCallOverlay.tsx', 'data-team-call="ringing"');
    expect(ringing).toMatch(/role="alertdialog"/);
    expect(ringing).toMatch(/data-call-surface/);
    const callWindow = tagWith('src/features/teamCalls/TeamCallOverlay.tsx', 'data-team-call="window"');
    expect(callWindow).toMatch(/role="dialog"/);
    expect(callWindow).toMatch(/data-call-surface/);
  });

  it("the operator's call window (minimized included)", () => {
    const tag = tagWith('src/features/calls/FloatingOperatorCallWindow.tsx', "aria-label={safeT('inbox.callSurface.callDuration'");
    expect(tag).toMatch(/role="dialog"/);
    expect(tag).toMatch(/data-call-surface/);
    // One element for both sizes: minimized is a class, not another element without the mark.
    expect(source('src/features/calls/FloatingOperatorCallWindow.tsx')).toMatch(/isMinimized\s*\?/);
  });

  it("the call's cards in the Inbox's side panel: docked, floated out, and on in another conversation", () => {
    const file = 'src/components/inbox/SidebarCallCard.tsx';
    expect(tagWith(file, 'aria-label={surfaceTitle}')).toMatch(/data-call-surface/);
    const text = source(file);
    for (const branch of ["if (surfaceMatches && floatingMode !== 'docked')", 'if (otherActive)']) {
      const at = text.indexOf(branch);
      expect(at, branch).toBeGreaterThan(-1);
      const card = text.slice(at, text.indexOf('>', text.indexOf('<Card', at)));
      expect(card, branch).toMatch(/data-call-surface/);
    }
  });

  it("the Live Desk's media console", () => {
    expect(tagWith('src/components/call-center/OperatorMediaConsole.tsx', 'bg-call-stage text-call-stage-foreground shadow-md')).toMatch(
      /data-call-surface/,
    );
  });

  it('the guide counts a call surface or any dialog but its own, a closed one or a hidden one; never by aria-hidden', () => {
    const guide = source('src/features/onboarding/OnboardingExperience.tsx');
    const look = guide.slice(guide.indexOf('function upOnPage'), guide.indexOf('function pageAtRest'));
    expect(look).toContain(`closest('[data-onboarding]')`);
    expect(look).toContain(`closest('[hidden], [inert]')`);
    expect(look).not.toMatch(/closest\([^)]*aria-hidden/);
    expect(look).toContain(`upOnPage('[data-call-surface]')`);
    expect(look).toContain(`upOnPage('[role="dialog"], [role="alertdialog"], [data-call-surface]')`);
  });
});
