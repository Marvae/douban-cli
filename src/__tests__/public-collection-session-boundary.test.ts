import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getUserCollectionPage } from '../api/collection.ts';
import { loginFromCookieStdin } from '../auth/index.ts';
import { tempDir } from './temp-dir.ts';

const fixture = readFileSync(new URL('./fixtures/movie-collection-page.html', import.meta.url), 'utf8');
const readPublic = () => getUserCollectionPage({ kind: 'movie', userId: 'someone-else', status: 'collect', count: 2 });
let storage: string;

beforeEach(() => {
  const home = tempDir();
  storage = join(home, 'storage');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('DOUBAN_CLI_HOME', storage);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(fixture, { headers: { 'Content-Type': 'text/html' } })));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('reads public collections anonymously even with a valid cached login', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response('<a class="lnk-mine" href="https://www.douban.com/people/alice/">Alice</a>'));
  await loginFromCookieStdin(Readable.from(['dbcl2=fixture; ck=sample']));
  vi.mocked(fetch).mockClear();
  expect((await readPublic()).items).toHaveLength(2);
  expect(fetch).toHaveBeenCalledOnce();
  expect(new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers).has('Cookie')).toBe(false);
});

it('leaves a malformed local cache untouched on public reads', async () => {
  mkdirSync(storage, { mode: 0o700 });
  const cache = join(storage, 'auth.json');
  writeFileSync(cache, '{malformed-cache', { mode: 0o600 });
  await readPublic();
  expect(readFileSync(cache, 'utf8')).toBe('{malformed-cache');
});
