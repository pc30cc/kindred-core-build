/**
 * A smart action's hours (src/lib/widget/smartEngine.ts evaluateSchedule):
 * "From" and "To" are two separate fields, and each holds on its own. "From"
 * alone runs to the end of the day, "To" alone from its start.
 */
import { describe, expect, it } from 'vitest';
import { evaluateSchedule, type SmartScheduleConfig } from '../../lib/widget/smartEngine';

/** Tehran is UTC+3:30. */
const at = (hhmm: string) => new Date(new Date(`2026-10-18T${hhmm}:00Z`).getTime() - 3.5 * 3_600_000);

const CASES: Array<[SmartScheduleConfig, string, string]> = [
  [{ time_from: '09:00' }, '03:00', 'outside_window'],
  [{ time_from: '09:00' }, '09:00', 'active'],
  [{ time_from: '09:00', time_to: null }, '23:59', 'active'],
  [{ time_to: '17:00' }, '23:00', 'outside_window'],
  [{ time_to: '17:00' }, '17:00', 'active'],
  [{ time_from: null, time_to: '17:00' }, '00:00', 'active'],
  [{ time_from: '09:00', time_to: '17:00' }, '12:00', 'active'],
  [{ time_from: '09:00', time_to: '17:00' }, '18:00', 'outside_window'],
  [{ time_from: '22:00', time_to: '06:00' }, '03:00', 'active'],
  [{ time_from: '22:00', time_to: '06:00' }, '12:00', 'outside_window'],
  [{ weekdays: [0] }, '03:00', 'active'],
  [{ weekdays: [1] }, '03:00', 'outside_window'],
  [{}, '03:00', 'active'],
];

describe('the hours of a schedule', () => {
  it.each(CASES)('%j at %s → %s', (schedule, time, state) => {
    expect(evaluateSchedule({ timezone: 'Asia/Tehran', ...schedule }, at(time)).state).toBe(state);
  });
});
