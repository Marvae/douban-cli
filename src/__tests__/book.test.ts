import { afterEach, describe, expect, it, vi } from 'vitest';
import { getBookInfo, getBookInfoByIsbn, getBookNotes } from '../api/book.ts';
import { parseBookDetailHtml, parseBookMediaList } from '../api/book-parsers.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('book parsers', () => {
  it('parses current chart media blocks', () => {
    const html = `
      <li class="media clearfix">
        <strong class="green-num-box">1</strong>
        <span class="trend up"></span><span class="rank-value">2</span>
        <a href="https://book.douban.com/subject/1234567/"><img class="subject-cover" src="cover.jpg"></a>
        <div class="media__body">
          <h2><a class="fleft" href="https://book.douban.com/subject/1234567/">测试图书</a></h2>
          <p class="subject-abstract color-gray">作者 / 2026 / 出版社</p>
          <p class="subject-rating"><span class="font-small fleft">9.1</span><span class="fleft ml8 color-gray">(123人评价)</span></p>
          <div class="subject-tags"><span class="tag">小说</span></div>
        </div>
      </li>`;

    expect(parseBookMediaList(html)[0]).toMatchObject({
      id: '1234567',
      title: '测试图书',
      rating: '9.1',
      rating_count: 123,
      rank: 1,
      trend: 'up 2',
      tags: ['小说']
    });
  });

  it('parses detail fields and rating distribution from HTML', () => {
    const html = `
      <meta property="og:image" content="cover.jpg">
      <span property="v:itemreviewed">测试书</span>
      <strong property="v:average">9.2</strong>
      <span property="v:votes">12,345</span>
      <div id="info">
        <span class="pl">作者</span>: <a>作者甲</a><br>
        <span class="pl">出版社</span>: 测试出版社<br>
        <span class="pl">副标题</span>: 一个副标题<br>
        <span class="pl">ISBN</span>: 9781234567890<br>
      </div>
      <div class="rating_per">50.0%</div>
      <span class="rating_per">30.0%</span><span class="rating_per">15.0%</span>
      <span class="rating_per">4.0%</span><span class="rating_per">1.0%</span>
      <div class="indent" id="link-report"><div class="intro">这是简介</div></div>`;

    expect(parseBookDetailHtml(html)).toMatchObject({
      title: '测试书',
      rating: '9.2',
      rating_count: 12345,
      author: '作者甲',
      publisher: '测试出版社',
      subtitle: '一个副标题',
      isbn: '9781234567890',
      summary: '这是简介'
    });
  });
});

describe('book API orchestration', () => {
  it('keeps note paragraphs and distinguishes an unknown page from a page number', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ annotations: [
      { id: '1', chapter: '序', page: 0, abstract: '第一段\r\n\r\n第二段<br>第三行' },
      { id: '2', page: 202, chapter: '尾声', abstract: '笔记', url: 'https://example.org/' }
    ] })));
    const { items } = await getBookNotes('42');
    expect(items).toMatchObject([
      { page: null, content: '第一段\n\n第二段\n第三行' },
      { page: 202, chapter: '尾声', url: 'https://book.douban.com/annotation/2/' }
    ]);
  });

  it('rejects malformed annotation responses instead of returning an empty list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));

    await expect(getBookNotes('2567698')).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
  });

  it('rejects malformed annotation entries without leaking TypeErrors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ annotations: [null] })));

    await expect(getBookNotes('2567698')).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
  });

  it('reuses the redirected edition, preserves real zeroes and flags unknown counts', async () => {
    const fetchMock = vi.fn<typeof fetch>(async input => {
      const url = String(input);
      if (url.includes('/isbn/')) {
        const page = new Response(`<span property="v:itemreviewed">示例 (新版)</span>
          <div id="info"><span class="pl">出版时间:</span> 2021-1-1<br/></div>
          <a href="reviews">全部 17 条</a><a href="comments">全部 5 条</a>
          <div id="dir_42_full">第一章<br/>第二章 · · · (<a>收起</a>)</div>`);
        Object.defineProperty(page, 'url', { value: 'https://book.douban.com/subject/42/' });
        return page;
      }
      if (url.endsWith('/tags')) return Response.json({ tags: [] });
      if (url.includes('recommendations')) return Response.json([]);
      return Response.json({ title: '示例 (新版)', comment_count: 0, has_ebook: false });
    });
    vi.stubGlobal('fetch', fetchMock);
    const detail = await getBookInfoByIsbn('9787536692930');
    expect(detail).toMatchObject({ id: '42', title: '示例 (新版)', pubdate: '2021-1-1', catalog: '第一章 第二章',
      comment_count: 0, review_count: 17, missing: ['rating_count', 'annotation_count'] });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith('https://book.douban.com/'))).toHaveLength(1);
  });

  it('maps the current mobile array schema and dedicated tags endpoint', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/tags')) {
        return Response.json({ tags: ['科幻', '中国科幻'] });
      }
      if (url.includes('m.douban.com/rexxar/api/v2/book/2567698')) {
        return Response.json({
          title: '三体',
          rating: { value: 8.9, count: 517251 },
          author: ['刘慈欣'],
          press: ['重庆出版社'],
          pubdate: ['2008-1'],
          subtitle: ['“地球往事”三部曲之一'],
          pages: ['302'],
          price: ['23.00'],
          comment_count: 124664,
          review_count: 4778,
          intro: '测试简介',
          cover_url: 'cover.jpg'
        });
      }
      return new Response('blocked', { status: 403 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const detail = await getBookInfo('2567698');

    expect(detail).toMatchObject({
      title: '三体',
      publisher: '重庆出版社',
      pubdate: '2008-1',
      subtitle: '“地球往事”三部曲之一',
      pages: '302',
      price: '23.00',
      tags: ['科幻', '中国科幻']
    });
  });

  it('does not request more data after a rate limit when a detail source succeeded', async () => {
    const fetchMock = vi.fn<typeof fetch>(async input => {
      if (String(input).endsWith('/tags')) return Response.json({ tags: [] });
      if (String(input).includes('/subject/')) return new Response('busy', { status: 429, headers: { 'Retry-After': '120' } });
      return Response.json({ title: '三体' });
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(getBookInfo('2567698')).resolves.toMatchObject({ title: '三体', partial: true });
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/recommendations'))).toBe(false);
  });

  it('falls back to HTML when the mobile detail endpoint fails', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/subject/1234567/')) {
        return new Response(`
          <span property="v:itemreviewed">HTML 书籍</span>
          <strong property="v:average">8.8</strong>
          <div id="info">
            <span class="pl">作者</span>: 网页作者<br>
            <span class="pl">出版社</span>: 网页出版社<br>
            <span class="pl">ISBN</span>: 9781234567890<br>
          </div>`, { status: 200 });
      }
      return new Response('failed', { status: 500 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const detail = await getBookInfo('1234567');

    expect(detail).toMatchObject({
      title: 'HTML 书籍',
      partial: true,
      warnings: expect.arrayContaining([expect.stringContaining('移动端详情')]),
      rating: '8.8',
      author: '网页作者',
      publisher: '网页出版社',
      isbn: '9781234567890'
    });
  });
});
