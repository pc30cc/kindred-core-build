// @vitest-environment node
/** One at a time per key, in the order asked (server/lib/turns.ts). */
import { describe, expect, it } from 'vitest';
import { inTurn } from '../../../server/lib/turns.js';

/** A piece of work that says when it began and ends when it is told. */
function piece(log: string[], name: string) {
  let end!: (fail?: Error) => void;
  const ended = new Promise<string>((resolve, reject) => { end = (fail) => { log.push(`${name} ends`); if (fail) reject(fail); else resolve(name); }; });
  return { end, work: () => { log.push(`${name} begins`); return ended; } };
}
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });

describe('inTurn', () => {
  it('runs the work of one key in the order it was asked for, and other keys beside it', async () => {
    const log: string[] = [];
    const [a, b, c, other] = ['a', 'b', 'c', 'other'].map((name) => piece(log, name));
    const all = [inTurn('one', a.work), inTurn('one', b.work), inTurn('one', c.work), inTurn('two', other.work)];
    await settle();
    expect(log).toEqual(['a begins', 'other begins']);
    a.end(); await settle();
    b.end(); await settle();
    c.end(); other.end();
    expect(await Promise.all(all)).toEqual(['a', 'b', 'c', 'other']);
    expect(log).toEqual(['a begins', 'other begins', 'a ends', 'b begins', 'b ends', 'c begins', 'c ends', 'other ends']);
  });

  it('a failure is that caller\'s alone', async () => {
    const log: string[] = [];
    const [a, b] = ['a', 'b'].map((name) => piece(log, name));
    const [first, second] = [inTurn('one', a.work), inTurn('one', b.work)];
    const failed = expect(first).rejects.toThrow('no');
    await settle();
    a.end(new Error('no'));
    await failed;
    b.end();
    expect(await second).toBe('b');
    // Work that throws before it waits for anything is a failure like any other.
    await expect(inTurn('one', () => { throw new Error('at once'); })).rejects.toThrow('at once');
    expect(await inTurn('one', async () => 'after')).toBe('after');
  });
});
