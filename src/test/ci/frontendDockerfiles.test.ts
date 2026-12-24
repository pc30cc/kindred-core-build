/**
 * `Dockerfile` is the frontend image under the name a Coolify resource asks
 * for by default: the same instructions as Dockerfile.frontend, so either name
 * builds either brand.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** The instructions alone: no comment, no blank line. */
const instructions = (file: string) => readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() && !/^\s*#/.test(line));

it('Dockerfile builds what Dockerfile.frontend builds', () => {
  expect(instructions('Dockerfile')).toEqual(instructions('Dockerfile.frontend'));
});
