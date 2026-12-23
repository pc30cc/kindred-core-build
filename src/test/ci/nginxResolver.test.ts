/**
 * The panel's nginx resolves BACKEND_URL when a request comes in, and that is
 * a container's name in the documented compose setup (http://backend:3001).
 * nginx asks the resolvers of its list in turn, not in order, and takes a "no
 * such host" as final: only Docker's own DNS may be in the list, which knows
 * the containers and forwards every other name.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const directives = readFileSync('nginx.conf.template', 'utf8')
  .split('\n')
  .map((line) => line.replace(/#.*$/, '').trim());

describe('nginx.conf.template: resolver', () => {
  it("asks Docker's DNS only", () => {
    const resolvers = directives.filter((line) => /^resolver\s/.test(line));
    expect(resolvers).toHaveLength(1);
    const servers = resolvers[0].replace(/;$/, '').split(/\s+/).slice(1).filter((arg) => !arg.includes('='));
    expect(servers).toEqual(['127.0.0.11']);
  });
});
