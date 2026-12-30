import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCurrentUserProfile } from '../api/account.ts';
import { getUserCollectionPageWithSession } from '../api/collection.ts';

afterEach(() => vi.unstubAllGlobals());

const collection = `<span class="subject-num">1-1 / 1</span>
  <li class="item"><a href="/subject/42/">Example</a>
    <div class="date"><span class="rating4-t"></span>2026-08-10</div>
    <div class="comment">Great</div>
  </li>`;
const options = { kind: 'movie', userId: 'alice', status: 'collect', count: 15 } as const;
const account = { id: 'alice', name: 'Alice', url: 'https://www.douban.com/people/alice/' };
const mine = `<a class="lnk-mine" href="${account.url}">Alice</a>`;

function respond(...pages: string[]) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const page of pages) fetchMock.mockResolvedValueOnce(new Response(page));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('authenticated account reads', () => {
  it.each(['book', 'movie'] as const)('includes signed-in-only %s entries when a session is supplied', async kind => {
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const signedIn = new Headers(init?.headers).get('Cookie') === 'dbcl2=secret';
      const page = collection.replace('href="/', `href="https://${kind}.douban.com/`);
      return new Response(signedIn ? page : '<span class="subject-num">0-0 / 0</span>');
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(getUserCollectionPageWithSession({ ...options, kind })).resolves.toMatchObject({
      items: [], total: 0, partial: false
    });
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).has('Cookie')).toBe(false);
    await expect(getUserCollectionPageWithSession({ ...options, kind }, '  dbcl2=secret  ')).resolves.toMatchObject({
      items: [{ id: '42', url: `https://${kind}.douban.com/subject/42/` }], total: 1, partial: false
    });
  });

  it('uses anonymous access for a blank optional session', async () => {
    const mock = respond(collection);
    await getUserCollectionPageWithSession(options, '   ');
    expect(new Headers(mock.mock.calls[0][1]?.headers).has('Cookie')).toBe(false);
  });

  it('loads the current profile from the authenticated mine page', async () => {
    const mock = respond(mine);
    await expect(getCurrentUserProfile('dbcl2=secret')).resolves.toEqual(account);
    expect(mock).toHaveBeenCalledOnce();
    expect(mock.mock.calls[0][0]).toBe('https://www.douban.com/mine/');
    expect(new Headers(mock.mock.calls[0][1]?.headers).get('Cookie')).toBe('dbcl2=secret');
  });

  it.each([
    ['heading', '<h1><span>Alice</span>（<a href="/edit">编辑</a>）</h1>', '?_i=example'],
    ['title', '<title>Alice 的豆瓣</title>', '']
  ])('reads the redirected profile from its %s', async (_, html, query) => {
    const page = new Response(html, { headers: { 'Content-Type': 'text/html' } });
    Object.defineProperty(page, 'url', { value: account.url + query });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page));
    await expect(getCurrentUserProfile('dbcl2=secret')).resolves.toEqual(account);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('does not infer the current account from arbitrary profile links', async () => {
    const mock = respond('<a href="https://www.douban.com/people/not-the-user/">Not the user</a>', mine);
    await expect(getCurrentUserProfile('dbcl2=secret')).resolves.toEqual(account);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('marks anonymous fallback as partial because private records may be missing', async () => {
    respond('<title>登录豆瓣</title>', collection);
    const result = await getUserCollectionPageWithSession(options, 'dbcl2=STALE');
    expect(result.items).toHaveLength(1);
    expect(result.partial).toBe(true);
    expect(result.warnings).toContainEqual(expect.stringContaining('已改用匿名请求'));
  });

  it('reports partial collection warnings to the caller', async () => {
    respond(collection.replace('1-1 / 1', '1-2 / 2'));
    const result = await getUserCollectionPageWithSession(options, 'dbcl2=secret');
    expect(result.items).toHaveLength(1);
    expect(result.partial).toBe(true);
    expect(result.warnings).toEqual([expect.stringContaining('页面预计 2 条，实际解析 1 条')]);
  });
});
