/**
 * The frontend container gets the environment it starts with.
 *
 * docker-entrypoint.sh ends at once when a variable of its list is empty, and
 * `restart: unless-stopped` then starts it again for ever. `--env-file` only
 * fills the `${...}` of the compose file, so each one has to be named there.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const required = /^for var in ([A-Z0-9_ ]+); do$/m.exec(readFileSync('docker-entrypoint.sh', 'utf8'))?.[1].split(' ') ?? [];
const example = readFileSync('.env.docker.example', 'utf8');

/** The `environment:` list of the compose file's frontend service, as name → value. */
function frontendEnv(file: string): Map<string, string> {
  const service = /\n {2}frontend:\n([\s\S]*?)\n {2}[a-z][a-z0-9-]*:\n/.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
  return new Map([...service.matchAll(/^ {6}- ([A-Z0-9_]+)=(.*)$/gm)].map((m) => [m[1], m[2]]));
}

describe.each(['docker-compose.yml', 'docker-compose.yaml'])('%s: the frontend', (file) => {
  it('is given every variable its entrypoint asks for', () => {
    expect(required).toContain('BACKEND_URL');
    expect([...frontendEnv(file).keys()]).toEqual(expect.arrayContaining(required));
  });

  it("reaches the backend's container unless told otherwise, as the example file says", () => {
    const fallback = /^\$\{BACKEND_URL:-(.+)\}$/.exec(frontendEnv(file).get('BACKEND_URL') ?? '')?.[1];
    expect(fallback).toBe('http://backend:3001');
    expect(example).toMatch(new RegExp(`^BACKEND_URL=${fallback}$`, 'm'));
  });
});
