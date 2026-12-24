/** A date field's value and the time it stands for (src/lib/localDateTime.ts). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fromLocalInput, toLocalInput } from '@/lib/localDateTime';

describe('the value of a date and time field', () => {
  it.each(['0002-12-25T10:00', '0020-12-25T10:00', '0202-12-25T10:00', '2027-12-25T10:00'])('%s, on the way to a full year, stays as typed', (typed) => {
    expect(toLocalInput(fromLocalInput(typed))).toBe(typed);
  });

  it('nothing, or no date, is an empty field', () => {
    expect([toLocalInput(null), toLocalInput(undefined), toLocalInput('soon'), fromLocalInput(''), fromLocalInput('soon')]).toEqual(['', '', '', null, null]);
  });

  it('is written once', () => {
    for (const file of [
      'src/components/admin/desktop/DesktopCampaignsTab.tsx', 'src/components/admin/macos/MacosMaintenanceTab.tsx',
      'src/components/admin/mobile/android/AndroidInAppTab.tsx', 'src/components/app/widget/smart/SmartRuleEditor.tsx',
    ]) expect(readFileSync(file, 'utf8')).toMatch(/import \{ fromLocalInput, toLocalInput \} from '@\/lib\/localDateTime'/);
  });
});
