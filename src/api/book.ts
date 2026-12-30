import {
  BOOK_BASE,
  cleanParagraphs,
  cleanText,
  fetchHtml,
  fetchHtmlPage,
  fetchJson,
  HttpRequestError,
  isRecord,
  partialRead,
  readWarning,
  ResponseSchemaError,
  type PartialRead
} from './common.js';
import { parseBookDetailHtml, parseBookMediaList, type ParsedBookDetail } from './book-parsers.js';
import { searchSubjects, type SearchReadOptions } from './search.js';
import {
  listSubjectCollection,
  readPostPage,
  resolveRecommendations,
  type SubjectPaginatedResult,
  type SubjectRecommendation
} from './subject.js';

export interface BookItem {
  id: string;
  title: string;
  rating: string;
  rating_count: number;
  meta: string;
  url: string;
  cover?: string;
  rank?: number;
  trend?: string;
  tags?: string[];
}

export interface BookSearchItem extends BookItem {
  year?: string;
}

export interface BookSeries {
  title: string;
  url: string;
  total?: number;
}

type BookCount = 'rating_count' | 'comment_count' | 'review_count' | 'annotation_count';

export interface BookDetail extends PartialRead {
  missing?: (BookCount | 'has_ebook')[];
  id: string;
  title: string;
  original_title: string;
  rating: string;
  rating_count: number;
  rating_distribution: number[];
  author: string;
  translator: string[];
  publisher: string;
  producer: string[];
  pubdate: string;
  subtitle: string;
  pages: string;
  price: string;
  binding: string;
  isbn: string;
  comment_count: number;
  review_count: number;
  annotation_count: number;
  tags: string[];
  summary: string;
  author_intro: string;
  catalog: string;
  cover: string;
  series: BookSeries | null;
  has_ebook: boolean;
  url: string;
  /** "喜欢读这本书的人也喜欢"; empty when the page block is unavailable. */
  recommendations: SubjectRecommendation[];
}

export interface BookNoteItem {
  id: string;
  user: string;
  chapter: string;
  page: number | null;
  content: string;
  time: string;
  url: string;
}

export const BOOK_CHART_CATEGORIES = {
  '全部': '',
  '文学': 'literary',
  '小说': 'novel',
  '历史文化': 'history',
  '社会纪实': 'social',
  '科学新知': 'tech',
  '艺术设计': 'art',
  '商业经管': 'business',
  '绘本漫画': 'comics'
} as const;

type BookCategory = keyof typeof BOOK_CHART_CATEGORIES;

export const BOOK_LATEST_CATEGORIES = Object.freeze(Object.keys(BOOK_CHART_CATEGORIES) as BookCategory[]);

export const BOOK_CHART_PAGE_LIMIT = 20;

function isBookCategory(value: string): value is BookCategory {
  return Object.hasOwn(BOOK_CHART_CATEGORIES, value);
}

function normalizeList(value: unknown): string[] {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of values) {
    let raw = '';
    if (typeof item === 'string' || typeof item === 'number') {
      raw = String(item);
    } else if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      raw = String(record.name || record.title || record.tag || '');
    }

    const text = cleanText(raw);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }

  return result;
}

function normalizeScalar(value: unknown): string {
  return normalizeList(value).join(' / ');
}

function normalizeCount(value: unknown): number | undefined {
  const count = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

/** Douban Book Top250 from the public mobile collection. */
export async function getBookTop250(start = 0, limit = 20, warnings?: string[]): Promise<BookItem[]> {
  if (!Number.isInteger(start) || start < 0) throw new Error('start 必须是非负整数');
  if (!Number.isInteger(limit) || limit <= 0) return [];
  return listSubjectCollection('book', 'book_top250', start, Math.min(limit, 250 - start), warnings);
}

/**
 * Get the current monthly popular book chart.
 */
export async function getBookChart(category = '全部', limit = 20): Promise<BookItem[]> {
  if (!Number.isInteger(limit) || limit <= 0) return [];
  if (limit > BOOK_CHART_PAGE_LIMIT) {
    throw new RangeError(`热门图书榜单最多返回 ${BOOK_CHART_PAGE_LIMIT} 条，当前请求 ${limit} 条`);
  }
  if (!isBookCategory(category)) {
    throw new Error(`不支持的榜单分类：${category}`);
  }
  const subcat = BOOK_CHART_CATEGORIES[category];

  const query = subcat ? `?subcat=${encodeURIComponent(subcat)}` : '';
  const html = await fetchHtml(`${BOOK_BASE}/chart${query}`, { Referer: BOOK_BASE });
  const items = parseBookMediaList(html);
  if (items.length === 0) {
    throw new ResponseSchemaError('热门图书榜页面未解析出预期条目', `${BOOK_BASE}/chart${query}`);
  }
  return items.slice(0, limit);
}

/**
 * Get recently published books, optionally filtered by category.
 */
export async function getLatestBooks(category = '全部', limit = 20): Promise<BookItem[]> {
  if (!Number.isInteger(limit) || limit <= 0) return [];
  if (limit > BOOK_CHART_PAGE_LIMIT) {
    throw new RangeError(`新书速递最多返回 ${BOOK_CHART_PAGE_LIMIT} 条，当前请求 ${limit} 条`);
  }
  if (!isBookCategory(category)) {
    throw new Error(`不支持的新书分类：${category}`);
  }

  const query = category === '全部' ? '' : `?subcat=${encodeURIComponent(category)}`;
  const html = await fetchHtml(`${BOOK_BASE}/latest${query}`, { Referer: BOOK_BASE });
  const items = parseBookMediaList(html);
  if (items.length === 0) {
    throw new ResponseSchemaError('新书速递页面未解析出预期条目', `${BOOK_BASE}/latest${query}`);
  }
  return items.slice(0, limit);
}

/** Check the complete ISBN, including the check digit, before resolving a write target. */
export function parseIsbn(input: string): string | null {
  const value = input.trim().toUpperCase();
  if (!/^\d[\d -]*[\dX]$/.test(value)) return null;
  const compact = value.replace(/[ -]/g, '');
  if (!/^(?:97[89]\d{10}|\d{9}[\dX])$/.test(compact)) return null;
  const ten = compact.length === 10;
  const sum = [...compact].reduce((total, char, index) => {
    const weight = ten ? 10 - index : index % 2 ? 3 : 1;
    return total + weight * (char === 'X' ? 10 : Number(char));
  }, 0);
  return sum % (ten ? 11 : 10) === 0 ? compact : null;
}

/** The ISBN redirect already returns the edition's detail page. */
async function fetchIsbnPage(isbn: string) {
  const normalized = parseIsbn(isbn);
  if (!normalized) throw new Error(`ISBN 格式无效：${isbn}`);
  const url = `${BOOK_BASE}/isbn/${normalized}/`;
  const page = await fetchHtmlPage(url, { Referer: `${BOOK_BASE}/` });
  const target = new URL(page.url);
  const id = target.pathname.match(/^\/subject\/(\d+)\/?$/)?.[1];
  if (target.origin !== BOOK_BASE || !id) throw new Error(`未找到 ISBN 对应的图书：${normalized}`);
  return { id, html: page.html };
}

export async function resolveBookIdByIsbn(isbn: string): Promise<string> {
  return (await fetchIsbnPage(isbn)).id;
}

export async function getBookInfoByIsbn(isbn: string): Promise<BookDetail> {
  const { id, html } = await fetchIsbnPage(isbn);
  return getBookInfo(id, parseBookDetailHtml(html));
}

export async function searchBooks(
  keyword: string,
  start = 0,
  limit = 20,
  options: SearchReadOptions = {}
): Promise<BookSearchItem[]> {
  const results = await searchSubjects('book', keyword, start, limit, options);
  return results.map((item) => ({
    id: item.id,
    title: item.title,
    rating: item.rating,
    rating_count: item.rating_count,
    meta: item.subtitle || '-',
    year: item.year,
    url: item.url,
    cover: item.cover
  }));
}

interface MobileBookResponse {
  title?: string;
  original_title?: string;
  rating?: { value?: number; count?: number };
  author?: unknown;
  translator?: unknown;
  press?: unknown;
  publisher?: unknown;
  producers?: unknown;
  pubdate?: unknown;
  subtitle?: unknown;
  book_subtitle?: unknown;
  pages?: unknown;
  price?: unknown;
  comment_count?: number;
  review_count?: number;
  annotation_count?: number;
  tags?: unknown;
  intro?: string;
  summary?: string;
  author_intro?: string;
  catalog?: string;
  cover_url?: string;
  pic?: { large?: string; normal?: string } | string;
  book_series?: { title?: string; url?: string; total_number?: number };
  has_ebook?: boolean;
  url?: string;
}

async function fetchBookHtmlDetail(bookId: string): Promise<ParsedBookDetail> {
  const html = await fetchHtml(`${BOOK_BASE}/subject/${bookId}/`, { Referer: BOOK_BASE });
  return parseBookDetailHtml(html);
}

async function getBookTags(bookId: string): Promise<string[]> {
  const url = `https://m.douban.com/rexxar/api/v2/book/${bookId}/tags`;
  const data = await fetchJson<unknown>(
    url,
    { Referer: `https://m.douban.com/book/subject/${bookId}/` }
  );
  if (!isRecord(data) || !('tags' in data)) {
    throw new ResponseSchemaError('图书标签接口返回格式异常', url);
  }
  return normalizeList(data.tags);
}

/**
 * Get book detail from independent mobile, HTML, and tags sources. Any one of
 * the detail sources may fail without preventing the other from succeeding.
 */
export async function getBookInfo(id: string, page?: ParsedBookDetail): Promise<BookDetail> {
  const bookId = id.trim();
  if (!/^\d+$/.test(bookId)) throw new Error('书籍 ID 必须是纯数字');

  const url = `${BOOK_BASE}/subject/${bookId}/`;
  const [mobileResult, htmlResult, tagsResult] = await Promise.allSettled([
    fetchJson<MobileBookResponse>(`https://m.douban.com/rexxar/api/v2/book/${bookId}`, {
      Referer: `https://m.douban.com/book/subject/${bookId}/`
    }),
    page ?? fetchBookHtmlDetail(bookId),
    getBookTags(bookId)
  ]);

  const mobile = mobileResult.status === 'fulfilled' ? mobileResult.value : undefined;
  const html = htmlResult.status === 'fulfilled' ? htmlResult.value : undefined;
  const remoteTags = tagsResult.status === 'fulfilled' ? tagsResult.value : [];

  const blocked = [mobileResult, htmlResult, tagsResult].find(result => result.status === 'rejected'
    && result.reason instanceof HttpRequestError && (result.reason.status === 429 || result.reason.code === 'CHALLENGE'));
  const warnings: string[] = [];
  const mobileTitle = cleanText(mobile?.title);
  const title = mobileTitle || html?.title;
  if (!title) {
    if (blocked?.status === 'rejected') throw blocked.reason;
    if (mobileResult.status === 'rejected') throw mobileResult.reason;
    if (htmlResult.status === 'rejected') throw htmlResult.reason;
    throw new ResponseSchemaError('图书详情未返回书名', url);
  }
  if (mobileResult.status === 'rejected') warnings.push(readWarning('移动端详情读取失败', mobileResult.reason));
  else if (!mobileTitle) warnings.push('移动端详情未返回书名');
  if (htmlResult.status === 'rejected') warnings.push(readWarning('图书网页读取失败', htmlResult.reason));
  else if (!html?.title) warnings.push('图书网页未返回书名');
  if (tagsResult.status === 'rejected') warnings.push(readWarning('图书标签读取失败', tagsResult.reason));
  const recommendations = blocked ? html?.recommendations ?? []
    : await resolveRecommendations('book', bookId, html?.recommendations, { warnings });

  // Keep the existing numeric/boolean JSON fields for scripts, but identify
  // placeholders. A real zero must take precedence over a stale HTML count.
  const missing: NonNullable<BookDetail['missing']> = [];
  function count(key: BookCount, value: unknown, fallback?: number): number {
    const result = normalizeCount(value) ?? fallback;
    if (result === undefined) missing.push(key);
    return result ?? 0;
  }
  if (typeof mobile?.has_ebook !== 'boolean') missing.push('has_ebook');
  const mobileAuthor = normalizeList(mobile?.author);
  const mobileTranslator = normalizeList(mobile?.translator);
  const mobileProducer = normalizeList(mobile?.producers);
  const mobileTags = normalizeList(mobile?.tags);
  const mobilePic = typeof mobile?.pic === 'string'
    ? mobile.pic
    : mobile?.pic?.large || mobile?.pic?.normal || '';
  const mobileSeries = mobile?.book_series?.title
    ? {
      title: cleanText(mobile.book_series.title),
      url: cleanText(mobile.book_series.url || ''),
      total: normalizeCount(mobile.book_series.total_number) || undefined
    }
    : null;

  return {
    id: bookId,
    title,
    original_title: cleanText(mobile?.original_title || '') || html?.original_title || '-',
    rating: typeof mobile?.rating?.value === 'number' && mobile.rating.value > 0
      ? mobile.rating.value.toFixed(1)
      : html?.rating || '-',
    rating_count: count('rating_count', mobile?.rating?.count, html?.rating_count),
    rating_distribution: html?.rating_distribution || [],
    author: mobileAuthor.length > 0 ? mobileAuthor.join(' / ') : html?.author || '-',
    translator: mobileTranslator.length > 0 ? mobileTranslator : html?.translator || [],
    publisher: normalizeScalar(mobile?.press || mobile?.publisher) || html?.publisher || '-',
    producer: mobileProducer.length > 0 ? mobileProducer : html?.producer || [],
    pubdate: normalizeScalar(mobile?.pubdate) || html?.pubdate || '-',
    subtitle: normalizeScalar(mobile?.book_subtitle || mobile?.subtitle) || html?.subtitle || '-',
    pages: normalizeScalar(mobile?.pages) || html?.pages || '-',
    price: normalizeScalar(mobile?.price) || html?.price || '-',
    binding: html?.binding || '-',
    isbn: html?.isbn || '-',
    comment_count: count('comment_count', mobile?.comment_count, html?.comment_count),
    review_count: count('review_count', mobile?.review_count, html?.review_count),
    annotation_count: count('annotation_count', mobile?.annotation_count),
    ...(missing.length > 0 && { missing }),
    tags: remoteTags.length > 0 ? remoteTags : mobileTags.length > 0 ? mobileTags : html?.tags || [],
    summary: cleanText(mobile?.intro || mobile?.summary || '') || html?.summary || '-',
    author_intro: cleanText(mobile?.author_intro || '') || html?.author_intro || '-',
    catalog: cleanText(mobile?.catalog || '') || html?.catalog || '-',
    cover: cleanText(mobile?.cover_url || mobilePic) || html?.cover || '',
    series: mobileSeries || (html?.series ? { ...html.series } : null),
    has_ebook: mobile?.has_ebook === true,
    url: cleanText(mobile?.url || '') || url,
    recommendations,
    ...partialRead(warnings)
  };
}

export async function getBookNotes(
  bookId: string,
  start = 0,
  limit = 20
): Promise<SubjectPaginatedResult<BookNoteItem>> {
  return readPostPage('book', bookId, 'annotations', start, limit, (row, post) => {
    const chapter = cleanText(row.chapter) || cleanText(row.title);
    const content = cleanParagraphs(row.abstract);
    if (!chapter && !content) return null;
    return {
      ...post,
      user: (isRecord(row.author) && cleanText(row.author.name)) || post.user,
      chapter: chapter || '-', page: normalizeCount(row.page) || null, content,
      url: `${BOOK_BASE}/annotation/${post.id}/`
    };
  });
}
