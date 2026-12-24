/**
 * What a form changed, so that a save carries only that: two admins with the
 * same page open keep each other's changes. `seen` is what the form was
 * filled with, `mine` what it holds now, `stored` what is stored now. A page
 * over one flat settings row has useSettingsDraft for it.
 */
import { hashKey } from '@tanstack/react-query';

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);

/** By value, whatever the order of an object's keys. */
const same = (a: unknown, b: unknown) => hashKey([a]) === hashKey([b]);

/** `stored` with the form's changes in it, at any depth; a list is one value. */
export function withMyChanges<T extends object>(seen: object, mine: T, stored: object): T {
  const [before, now, out] = [seen as Fields, mine as Fields, { ...stored } as Fields];
  for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
    if (same(before[key], now[key])) continue;
    if (!(key in now)) delete out[key];
    else if (isFields(before[key]) && isFields(now[key]) && isFields(out[key])) out[key] = withMyChanges(before[key], now[key], out[key]);
    else out[key] = now[key];
  }
  return out as T;
}

/**
 * The fields of a save: those that moved. One that is an object goes whole,
 * so it is the stored one with only what moved inside it.
 */
export function changedPart<T extends object>(seen: object, mine: T, stored: object = mine): Partial<T> {
  const [before, now] = [seen as Fields, mine as Fields];
  const merged = withMyChanges(seen, mine, stored) as Fields;
  return Object.fromEntries(Object.keys(now).filter((key) => !same(before[key], now[key])).map((key) => [key, merged[key]])) as Partial<T>;
}
