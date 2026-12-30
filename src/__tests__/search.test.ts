import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as timing from '../utils/timing.ts';
import { Command } from 'commander';
import { registerAgentCommands } from '../commands/agent.ts';
import * as jsonInput from '../commands/json-input.ts';
import { parseIsbn, resolveBookIdByIsbn, searchBooks } from '../api/book.ts';
import { HttpRequestError } from '../api/http/errors.ts';
import { searchMovies } from '../api/search.ts';
import { withErrorHandler } from '../utils/error.ts';

vi.mock('../auth/index.js', () => ({ getOptionalSessionCookies: async () => undefined }));

const originalArgv = process.argv;

beforeEach(() => {
  vi.spyOn(timing, 'sleep').mockResolvedValue(undefined);
});

afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Hit = { id: string; title: string; type: string; year?: string; rating?: number };

function searchResponse(hits: Hit[], total = hits.length, start = 0): Response {
  return Response.json({
    banned: '', start, count: 20, total,
    items: hits.map((hit) => ({
      target_type: hit.type,
      target: { id: hit.id, title: hit.title, year: hit.year, rating: { value: hit.rating ?? 0, count: 10 }, card_subtitle: '中国 / 剧情' }
    }))
  });
}

const hitsFrom = (start: number, count: number): Hit[] => Array.from({ length: count }, (_, index) => (
  { id: String(start + index + 1), title: `电影 ${start + index + 1}`, type: 'movie' }
));

describe('search', () => {
  it('keeps movies and series, drops other kinds and reads year and rating', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => searchResponse([
      { id: '1', title: '醉梦', type: 'tv', year: '2026', rating: 7.9 },
      { id: '2', title: '醉梦', type: 'book' },
      { id: '3', title: '醉梦人', type: 'movie' }
    ])));

    await expect(searchMovies('醉梦')).resolves.toEqual([
      expect.objectContaining({ id: '1', type: 'tv', year: '2026', rating: '7.9', meta: '中国 / 剧情' }),
      expect.objectContaining({ id: '3', type: 'movie', rating: '-' })
    ]);
  });

  it('pages through results and keeps them when a later page fails', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const start = Number(new URL(String(input)).searchParams.get('start'));
      return start === 0 ? searchResponse(hitsFrom(0, 20), 60) : new Response('busy', { status: 403 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const warnings: string[] = [];

    await expect(searchMovies('测试', 0, 30, { warnings })).resolves.toHaveLength(20);
    expect(warnings).toEqual([expect.stringContaining('结果可能不完整')]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(timing.sleep).toHaveBeenCalledOnce();
  });

  it('distinguishes a genuine empty result from a page that cannot be parsed', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(searchResponse([]))
      .mockResolvedValueOnce(searchResponse([], 5))
      .mockResolvedValueOnce(Response.json({ items: [{ target_type: 'book', target: { id: '1' } }], total: 1 })));

    await expect(searchMovies('测试')).resolves.toEqual([]);
    await expect(searchMovies('测试')).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
    await expect(searchBooks('测试')).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
  });

  it.each([
    { items: [], banned: '关键词不可用', total: 0 },
    { items: [{ target_type: 'movie', target: { id: '2' } }], total: 2 }
  ])('keeps earlier hits when the next page is banned or malformed: %j', async (data) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(searchResponse(hitsFrom(0, 1), 2))
      .mockResolvedValueOnce(Response.json(data)));
    const warnings: string[] = [];
    const page = {};
    await expect(searchMovies('测试', 0, 2, { warnings, page })).resolves.toMatchObject([{ id: '1' }]);
    expect(page).toEqual({ total: 2, nextStart: 1 });
    expect(warnings).toEqual([expect.stringContaining('结果可能不完整')]);
  });

  it('advances the raw cursor over duplicates without skipping the rest of the page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => searchResponse([...hitsFrom(0, 1), ...hitsFrom(0, 4)])));
    const page = {};
    const results = await searchMovies('测试', 0, 2, { page });
    expect(results.map(hit => hit.id)).toEqual(['1', '2']);
    expect(page).toEqual({ total: 5, nextStart: 3 });
  });

  it('reuses repeated titles, preserves near matches, and stops a batch at a rate limit', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(searchResponse([
        { id: '11', title: '晴天', type: 'tv' },
        { id: '12', title: '青天', type: 'movie' },
        { id: '13', title: '青天', type: 'movie' }
      ]))
      .mockResolvedValueOnce(new Response('busy', { status: 429, headers: { 'Retry-After': '120' } }));
    vi.stubGlobal('fetch', fetchMock);
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const program = new Command();
    registerAgentCommands(program, program.command('book'));
    await program.parseAsync(['node', 'douban', 'resolve', '青天', '青天', '限流', '未查询', '--delay', '0', '--json']);
    const { partial, items } = JSON.parse(String(stdout.mock.calls[0]?.[0]));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(items.map((item: { status: string }) => item.status)).toEqual(['ambiguous', 'ambiguous', 'error', 'not_attempted']);
    expect(items[0]).not.toHaveProperty('id');
    expect(items[0].matches[0].title).toBe('晴天');
    expect(items[2].error.code).toBe('RATE_LIMITED');
    expect(partial).toBe(true);
    expect(process.exitCode).toBe(2);
  });

  it('checks later editions in the same page and applies edition filters without another request', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ target_type: 'book', target: {
      id: String(i + 1), title: i === 0 || i === 10 ? '示例' : '示例 (修订版)',
      card_subtitle: `作者甲 / 2020 / ${i === 10 ? '乙出版社' : '甲出版社'}`
    } }));
    const fetchMock = vi.fn(async () => Response.json({ items: rows, total: 40 }));
    vi.stubGlobal('fetch', fetchMock);
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const program = new Command();
    registerAgentCommands(program, program.command('book'));
    vi.spyOn(jsonInput, 'readJsonArray').mockReturnValue([
      { title: '示例', year: 2020 }, { title: '示例', publisher: '乙出版社' }, { title: '示例', author: '甲出版社' }
    ]);
    await program.parseAsync(['book', 'resolve', '--file', '-', '--json'], { from: 'user' });
    const [result, edition, wrongAuthor] = JSON.parse(stdout.mock.calls[0][0]).items;
    expect(edition).toMatchObject({ status: 'matched', id: '11' });
    expect(wrongAuthor.status).toBe('near');
    expect(result).toMatchObject({ status: 'ambiguous', checked: 20, hasMore: true });
    expect(result.matches.filter((hit: { exact: boolean }) => hit.exact).map((hit: { id: string }) => hit.id)).toEqual(['1', '11']);
    expect(result.matches[1].title).toBe('示例 (修订版)');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('maps book results to book list items', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => searchResponse([{ id: '34800934', title: '在森崎书店的日子', type: 'book', rating: 7.6 }])));
    await expect(searchBooks('森崎书店')).resolves.toEqual([
      expect.objectContaining({ id: '34800934', rating: '7.6', rating_count: 10, meta: '中国 / 剧情' })
    ]);
  });

  it('sends an explicitly supplied session and retries anonymously when it is rejected', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => (
      new Headers(init?.headers).get('Cookie')
        ? new Response('<title>登录豆瓣</title>', { headers: { 'Content-Type': 'text/html' } })
        : searchResponse(hitsFrom(0, 1))
    ));
    vi.stubGlobal('fetch', fetchMock);
    const warnings: string[] = [];

    await expect(searchMovies('沙丘', 0, 5, { cookies: 'dbcl2=STALE', warnings })).resolves.toHaveLength(1);
    expect(fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('Cookie'))).toEqual(['dbcl2=STALE', null]);
    expect(warnings).toEqual([expect.stringContaining('本地登录已失效')]);
  });

  it('classifies HTTP 429 as RATE_LIMITED with a login hint', async () => {
    process.argv = ['node', 'douban', 'search', '沙丘', '--json'];
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await withErrorHandler({ command: 'search' }, async () => {
      throw new HttpRequestError('HTTP 429', { code: 'HTTP_STATUS', status: 429, url: 'https://m.douban.com/' });
    })();
    const error = JSON.parse(String(stderr.mock.calls[0]?.[0])).error;
    expect(error).toMatchObject({ code: 'RATE_LIMITED', suggestion: expect.stringContaining('douban login') });
  });
});

describe('ISBN', () => {
  it('normalizes ISBN-10 and ISBN-13 input and rejects subject IDs', () => {
    expect(parseIsbn('978-7-5366-9293-0')).toBe('9787536692930');
    expect(parseIsbn('0 8044 2957 x')).toBe('080442957X');
    expect(parseIsbn('0804429571')).toBeNull();
    expect(parseIsbn('9787536692931')).toBeNull();
    expect(parseIsbn('2567698')).toBeNull();
  });

  it('resolves the subject through the /isbn/ redirect', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      const response = new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } });
      Object.defineProperty(response, 'url', { value: 'https://book.douban.com/subject/36892731/' });
      return response;
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(resolveBookIdByIsbn('9787536692930')).resolves.toBe('36892731');
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://book.douban.com/isbn/9787536692930/');
  });
});
