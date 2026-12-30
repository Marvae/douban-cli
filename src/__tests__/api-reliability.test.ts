import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as timing from '../utils/timing.ts';
import { getBookChart, getBookTop250, getLatestBooks } from '../api/book.ts';
import { getUserCollectionPage } from '../api/collection.ts';
import { getHot, getMovieDetail, getRank, getTop250 } from '../api/movie.ts';
import { getSubjectComments, getSubjectRatingStats, getSubjectReviews } from '../api/subject.ts';

beforeEach(() => {
  vi.spyOn(timing, 'sleep').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, { status, headers: { 'Content-Type': 'text/html' } });
}

describe('movie and book sources', () => {
  it('makes single-page book chart limits explicit', async () => {
    await expect(getBookChart('全部', 21)).rejects.toThrow('最多返回 20 条');
    await expect(getLatestBooks('全部', 50)).rejects.toThrow('最多返回 20 条');
  });

  it.each(['movie', 'book'] as const)('reads %s Top250 from the mobile collection, 50 per request', async (kind) => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const start = Number(url.searchParams.get('start'));
      const count = Number(url.searchParams.get('count'));
      return Response.json({ start, total: 250, subject_collection_items: Array.from({ length: count }, (_, index) => ({
        id: String(start + index + 1), title: `Item ${start + index + 1}`,
        rank: start + index + 1, rating: { value: 9.1, count: 100 },
        card_subtitle: '2026 / 中国 / 剧情 / 导演 / 演员'
      })) });
    });
    vi.stubGlobal('fetch', fetchMock);

    const items = await (kind === 'movie' ? getTop250(0, 60) : getBookTop250(0, 60));

    expect(items).toHaveLength(60);
    expect(items[0]).toMatchObject({ rank: 1, title: 'Item 1', rating: '9.1' });
    expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).search))
      .toEqual(['?start=0&count=50', '?start=50&count=10']);
  });

  it.each(['movie', 'book'] as const)('retains the %s Top250 prefix when the next request is rate limited', async kind => {
    const first = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, title: `Item ${i + 1}` }));
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ start: 0, total: 250, subject_collection_items: first }))
      .mockResolvedValueOnce(new Response('busy', { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    const warnings: string[] = [];
    const read = kind === 'movie' ? getTop250 : getBookTop250;
    expect(await read(0, 100, warnings)).toHaveLength(50);
    expect(warnings).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects an empty collection page that claims more items', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ start: 0, total: 250, subject_collection_items: [] })));
    await expect(getTop250(0, 10)).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
  });

  it.each(['movie', 'book'] as const)('stops %s Top250 at a long rate-limit cooldown instead of retrying', async (kind) => {
    const fetchMock = vi.fn(async () => new Response('busy', { status: 429, headers: { 'Retry-After': '120' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(kind === 'movie' ? getTop250() : getBookTop250()).rejects.toMatchObject({ status: 429 });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('returns structured schema errors for malformed list endpoints', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      return url.includes('/search_subjects')
        ? Response.json(null)
        : Response.json({ data: [null] });
    }));

    await expect(getHot('movie', '热门')).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
    await expect(getRank(17)).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
  });

  it('builds movie detail from the mobile API and asks the TV endpoint only for series', async () => {
    const requested: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      requested.push(new URL(url).pathname);
      if (url.includes('/recommendations')) return Response.json([]);
      if (url.includes('/movie/123')) {
        return Response.json({
          type: 'movie', title: '测试电影', year: '2026', intro: '简介', rating: { value: 8.8, count: 321 }, directors: [{ name: '导演甲' }],
          cover_url: 'not an image', pic: { large: 'https://img3.doubanio.com/cover.jpg' },
          trailers: [null, { id: '../bad' }, { id: '42', title: '中文预告', video_url: 'expiring' }]
        });
      }
      if (url.includes('/movie/456')) return Response.json({ type: 'tv', title: '测试剧集', rating: { value: 0 } });
      if (url.includes('/tv/456')) return Response.json({ episodes_count: 12 });
      return htmlResponse('forbidden', 403);
    }));

    const detail = await getMovieDetail('123');
    expect(detail).toMatchObject({
      title: '测试电影', type: 'movie', year: '2026', rating: '8.8', rating_count: 321, summary: '简介', directors: ['导演甲'],
      cover: 'https://img3.doubanio.com/cover.jpg'
    });
    expect(detail.trailers).toEqual([{ title: '中文预告', url: 'https://movie.douban.com/trailer/42/' }]);
    expect(requested.sort()).toEqual(['/rexxar/api/v2/movie/123', '/rexxar/api/v2/movie/123/recommendations']);

    requested.length = 0;
    const series = await getMovieDetail('456');
    expect(series).toMatchObject({ type: 'tv', rating: '-', episodes_count: 12 });
    expect(series.rating_count).toBeUndefined();
    expect(requested).toContain('/rexxar/api/v2/tv/456');
  });
});

describe('partial rating and collection data', () => {
  it('rejects malformed review and comment response objects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));

    await expect(getSubjectReviews('book', '123')).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
    await expect(getSubjectComments('movie', '123')).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
  });

  it('rejects malformed review and comment entries without leaking TypeErrors', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      return Response.json(url.includes('/reviews')
        ? { reviews: [null, {}, { id: '1', title: {}, abstract: [] }] }
        : { interests: [null, {}, { id: '2', comment: { text: 'changed schema' } }] });
    }));

    await expect(getSubjectReviews('book', '123')).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
    await expect(getSubjectComments('movie', '123')).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
  });

  it('preserves usable posts and the upstream total on a partially malformed page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      total: 12, interests: [{ id: '42', comment: '好看', user: { name: null } }, { id: '43', comment: [] }]
    })));
    const result = await getSubjectComments('movie', '123');
    expect(result).toMatchObject({ total: 12, partial: true, items: [{ id: '42', content: '好看' }] });
    expect(result.warnings).toHaveLength(1);
  });

  it('returns subject rating data when the distribution endpoint fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/rating?')) return htmlResponse('forbidden', 403);
      return Response.json({ rating: { value: 9.1, count: 100 } });
    }));

    const stats = await getSubjectRatingStats('movie', '123');
    expect(stats).toMatchObject({ value: 9.1, count: 100, stars: [0, 0, 0, 0, 0], partial: true, missing: 'distribution' });
    expect(stats.warnings).toHaveLength(1);
  });

  it('keeps a valid distribution without claiming the score is zero when detail fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async input => String(input).includes('/rating?')
      ? Response.json({ stats: [0, 0, 0, 0.25, 0.75], wish_count: 10 })
      : Response.json({})));
    await expect(getSubjectRatingStats('book', '123')).resolves.toMatchObject({
      partial: true, missing: 'rating', stars: [0, 0, 0, 25, 75], wish_count: 10
    });
  });

  it('parses movie collection totals and resumes inside an upstream page', async () => {
    const items = Array.from({ length: 30 }, (_, index) => `
      <li class="item">
        <a href="https://movie.douban.com/subject/${index + 1}/">电影 ${index + 1}</a>
        <div class="date"><span class="rating4-t"></span>2026-01-01</div>
        <div class="comment">短评 ${index + 1}</div>
      </li>`).join('');
    vi.stubGlobal('fetch', vi.fn(async () => htmlResponse(`
      <span class="subject-num">1-30 / 100</span>
      <ul>${items}</ul>
      <span class="next"><a href="?start=30">后页</a></span>`)));

    const page = await getUserCollectionPage({
      kind: 'movie',
      userId: 'tester',
      status: 'collect',
      start: 0,
      count: 15
    });

    expect(page.items).toHaveLength(15);
    expect(page.total).toBe(100);
    expect(page.nextStart).toBe(15);
    expect(page.partial).toBe(false);
    expect(page.items[0]).toMatchObject({ kind: 'movie', rating: 4, comment: '短评 1' });
  });

  it.each([
    { next: 2, ids: [2, 3], total: 4, warning: '重复' },
    { next: 3, ids: [4], total: 4, warning: '预计读取 4 条' },
    { next: 2, ids: [3], total: 3, warning: '收藏总数' }
  ])('reports incomplete coverage across collection pages: $warning', async ({ next, ids, total, warning }) => {
    const rows = (values: number[]) => values.map((id) => `<li class="item"><a href="/subject/${id}/">电影 ${id}</a></li>`).join('');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(htmlResponse(`<span class="subject-num">1-2 / 4</span>${rows([1, 2])}
        <span class="next"><a href="?start=${next}">后页</a></span>`))
      .mockResolvedValueOnce(htmlResponse(`<span class="subject-num">${next + 1}-${total} / ${total}</span>${rows(ids)}`)));
    const result = await getUserCollectionPage({ kind: 'movie', userId: 'tester', status: 'wish', count: 10 });
    expect(result.items).toHaveLength(3);
    expect(result.partial).toBe(true);
    expect(result.warnings).toContainEqual(expect.stringContaining(warning));
  });

  it('supports book collection pages', async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request) => {
      void _input;
      return htmlResponse(`
        <span class="subject-num">1-1 / 1</span>
        <li class="subject-item">
          <div class="pic">
            <a href="https://book.douban.com/subject/42/"><img src="https://img.example.com/book-42.jpg"></a>
          </div>
          <div class="info">
            <h2><a href="https://book.douban.com/subject/42/">图书 42</a></h2>
            <div class="pub">作者 / 出版社 / 2026</div>
            <div class="short-note">
              <span class="date">2026-01-01 读过</span>
              <p class="comment">值得一读</p>
            </div>
          </div>
        </li>`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const page = await getUserCollectionPage({ kind: 'book', userId: 'tester', status: 'collect', count: 10 });
    expect(page.items[0]).toMatchObject({
      kind: 'book',
      id: '42',
      title: '图书 42',
      date: '2026-01-01',
      comment: '值得一读',
      cover: 'https://img.example.com/book-42.jpg'
    });
    expect(page.nextStart).toBeNull();
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get('mode')).toBe('grid');
  });

  it('separates collection metadata from user comments and finds image-only covers', async () => {
    const html = readFileSync(new URL('./fixtures/movie-collection-page.html', import.meta.url), 'utf8');
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      void input;
      return htmlResponse(html);
    });
    vi.stubGlobal('fetch', fetchMock);

    const page = await getUserCollectionPage({
      kind: 'movie',
      userId: 'tester',
      status: 'collect',
      count: 2
    });

    expect(page.items).toEqual([
      {
        kind: 'movie',
        id: '37235567',
        title: '坏蛋联盟2 / The Bad Guys 2',
        url: 'https://movie.douban.com/subject/37235567/',
        rating: 4,
        date: '2026-08-09',
        comment: '',
        cover: 'https://img.example.com/bad-guys-2.webp'
      },
      {
        kind: 'movie',
        id: '42',
        title: '示例电影 / Example Movie',
        url: 'https://movie.douban.com/subject/42/',
        rating: 5,
        date: '2026-08-10',
        comment: '真正的用户短评',
        cover: 'https://img.example.com/example.webp'
      }
    ]);
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get('mode')).toBe('grid');
  });

  it('stops annual stats at the year boundary without truncating full collection reads', async () => {
    const first = `<span class="subject-num">1-2 / 3</span>
      <li class="item"><a href="/subject/1/">A</a><span class="date">2026-01-01</span></li>
      <li class="item"><a href="/subject/2/">B</a><span class="date">2025-12-31</span></li>
      <span class="next"><a href="?start=2">后页</a></span>`;
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(htmlResponse(first)).mockResolvedValueOnce(htmlResponse(first))
      .mockResolvedValueOnce(htmlResponse('busy', 403));
    vi.stubGlobal('fetch', fetchMock);
    const options = { kind: 'movie', userId: 'tester', status: 'collect' } as const;
    await expect(getUserCollectionPage({ ...options, stopBefore: '2026-01-01' }))
      .resolves.toMatchObject({ partial: false, nextStart: 2 });
    expect(fetchMock).toHaveBeenCalledOnce();
    await expect(getUserCollectionPage(options)).resolves.toMatchObject({ partial: true, interrupted: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([undefined, 7, 0])('paces only subsequent collection pages (delay: %s)', async pageDelayMs => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const start = Number(new URL(String(input)).searchParams.get('start') || 0);
      const itemCount = start === 0 ? 15 : 1;
      const items = Array.from({ length: itemCount }, (_, index) => {
        const id = start + index + 1;
        return `<li class="item"><a href="https://movie.douban.com/subject/${id}/">电影 ${id}</a></li>`;
      }).join('');
      const next = start === 0 ? '<span class="next"><a href="?start=15">后页</a></span>' : '';
      return htmlResponse(`<span class="subject-num">${start + 1}-${start + itemCount} / 16</span>${items}${next}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const page = await getUserCollectionPage({
      kind: 'movie',
      userId: 'tester',
      status: 'collect',
      count: 16,
      pageDelayMs
    });

    expect(page.items).toHaveLength(16);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.mocked(timing.sleep).mock.calls).toEqual(pageDelayMs === 0 ? [] : [[pageDelayMs ?? 1000]]);
  });
});
