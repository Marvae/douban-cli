import { cleanParagraphs, cleanText, fetchJson, isRecord, normalizeTitle, PAGE_DELAY_MS, readWarning, ResponseSchemaError, type PartialRead } from './common.js';
import { sleep } from '../utils/timing.js';

export type SubjectKind = 'movie' | 'book';

export interface CollectionSubject {
  id: string;
  title: string;
  rank: number;
  rating: string;
  rating_count: number;
  meta: string;
  cover: string;
  description: string;
  /** Release date such as `10.05`; present on now-showing lists. */
  release_date?: string;
  url: string;
}

/** Read a public mobile collection such as `movie_top250` or `movie_showing`. */
async function getSubjectCollection(
  kind: SubjectKind,
  collection: string,
  start = 0,
  count = 25
): Promise<{ items: CollectionSubject[]; total: number }> {
  if (!Number.isInteger(start) || start < 0) throw new Error('start 必须是非负整数');
  const url = `https://m.douban.com/rexxar/api/v2/subject_collection/${collection}/items?start=${start}&count=${count}`;
  const data = await fetchJson<unknown>(url, {
    Referer: `https://m.douban.com/subject_collection/${collection}`
  });
  if (!isRecord(data) || !Array.isArray(data.subject_collection_items) || data.start !== start) {
    throw new ResponseSchemaError('移动榜单返回格式或分页起点异常', url);
  }
  const items = data.subject_collection_items.flatMap((item, index): CollectionSubject[] => {
    if (!isRecord(item)) return [];
    const id = String(item.id ?? '');
    const title = typeof item.title === 'string' ? cleanText(item.title) : '';
    if (!/^\d+$/.test(id) || !title) return [];
    const rating = isRecord(item.rating) ? item.rating : {};
    const cover = typeof item.cover_url === 'string'
      ? item.cover_url
      : isRecord(item.cover) && typeof item.cover.url === 'string' ? item.cover.url : '';
    return [{
      id,
      title,
      rank: Number.isInteger(item.rank) && Number(item.rank) > 0 ? Number(item.rank) : start + index + 1,
      rating: typeof rating.value === 'number' && Number.isFinite(rating.value) && rating.value > 0 ? rating.value.toFixed(1) : '-',
      rating_count: typeof rating.count === 'number' && rating.count > 0 ? Math.trunc(rating.count) : 0,
      meta: typeof item.card_subtitle === 'string' ? cleanText(item.card_subtitle) : '-',
      cover,
      description: typeof item.description === 'string' ? cleanText(item.description) : '',
      ...(typeof item.release_date === 'string' && item.release_date ? { release_date: item.release_date } : {}),
      url: `https://${kind}.douban.com/subject/${id}/`
    }];
  });
  if (items.length !== data.subject_collection_items.length) {
    throw new ResponseSchemaError('移动榜单包含无效条目', url);
  }
  const total = typeof data.total === 'number' && Number.isInteger(data.total) ? data.total : start + items.length;
  return { items, total };
}

/** Up to `limit` items of a public mobile collection, read 50 at a time. */
export async function listSubjectCollection(
  kind: SubjectKind,
  collection: string,
  start: number,
  limit: number,
  warnings?: string[]
): Promise<CollectionSubject[]> {
  const results: CollectionSubject[] = [];
  let cursor = start;
  while (results.length < limit) {
    if (cursor > start) await sleep(PAGE_DELAY_MS);
    try {
      const { items, total } = await getSubjectCollection(kind, collection, cursor, Math.min(50, limit - results.length));
      if (items.length === 0 && cursor < total) {
        throw new ResponseSchemaError('移动榜单未返回条目', `https://m.douban.com/subject_collection/${collection}`);
      }
      results.push(...items);
      cursor += items.length;
      if (cursor >= total) break;
    } catch (error) {
      if (!results.length || !warnings) throw error;
      warnings.push(readWarning(`榜单从第 ${cursor + 1} 项起读取失败`, error));
      break;
    }
  }
  return results.slice(0, limit);
}

/** Title of a movie, series or book from the public mobile API; used to label writes. */
export async function getSubjectTitle(kind: SubjectKind, subjectId: string): Promise<string> {
  const id = normalizeSubjectId(subjectId, kind);
  const url = `https://m.douban.com/rexxar/api/v2/${kind}/${id}`;
  const data = await fetchJson<unknown>(url, { Referer: mobileReferer(kind, id) });
  const title = isRecord(data) && typeof data.title === 'string' ? normalizeTitle(data.title, kind) : '';
  if (!title) throw new ResponseSchemaError('条目接口未返回标题', url);
  return title;
}

export interface SubjectRecommendation {
  id: string;
  title: string;
  rating: string;
  url: string;
  cover?: string;
  meta?: string;
}

/** Detail and recommendation cards expose the same picture in different fields. */
export function subjectCover(item: { cover_url?: unknown; pic?: unknown }): string | undefined {
  const pic = isRecord(item.pic) ? item.pic : {};
  return [item.cover_url, pic.large, pic.normal].find((value): value is string =>
    typeof value === 'string' && /^https:\/\/[\w-]+\.doubanio\.com\/\S+$/.test(value));
}

/**
 * "喜欢这部/本的人也喜欢": the page block when it parsed, otherwise the mobile API,
 * which keeps working when pages demand verification. Never fails the caller.
 */
export async function resolveRecommendations(
  kind: SubjectKind,
  subjectId: string,
  fromPage: SubjectRecommendation[] | undefined,
  { media = false, warnings }: { media?: boolean; warnings?: string[] } = {}
): Promise<SubjectRecommendation[]> {
  if (fromPage && fromPage.length > 0) return fromPage;
  const url = `https://m.douban.com/rexxar/api/v2/${kind}/${subjectId}/recommendations?count=10`;
  try {
    const data = await fetchJson<unknown>(url, { Referer: mobileReferer(kind, subjectId) });
    if (!Array.isArray(data)) throw new ResponseSchemaError('推荐接口返回格式异常', url);
    const cards = data.filter(isRecord).flatMap((item): SubjectRecommendation[] => {
      const id = String(item.id ?? '');
      const title = typeof item.title === 'string' ? normalizeTitle(item.title, kind) : '';
      if (!/^\d+$/.test(id) || !title) return [];
      const value = isRecord(item.rating) ? item.rating.value : undefined;
      const rating = typeof value === 'number' && value > 0 ? value.toFixed(1) : '-';
      const card: SubjectRecommendation = { id, title, rating, url: `https://${kind}.douban.com/subject/${id}/` };
      if (media) {
        card.cover = subjectCover(item);
        if (typeof item.card_subtitle === 'string') card.meta = cleanText(item.card_subtitle);
      }
      return [card];
    });
    if (cards.length < data.length) warnings?.push(`有 ${data.length - cards.length} 条相似推荐无法解析`);
    return cards;
  } catch (error) {
    warnings?.push(readWarning('相似推荐读取失败', error));
    return [];
  }
}

/** Parse the "喜欢这部/本的人也喜欢" block; empty when the page has none. */
export function parseSubjectRecommendations(html: string, kind: SubjectKind): SubjectRecommendation[] {
  const marker = kind === 'movie' ? /class=["'][^"']*recommendations-bd/ : /id=["']db-rec-section["']/;
  const start = html.search(marker);
  if (start < 0) return [];
  // The <dl> items are siblings; the block ends where the last </dl> meets </div>.
  let section = html.slice(start);
  const end = section.search(/<\/dl>\s*<\/div>/);
  if (end >= 0) section = section.slice(0, end + '</dl>'.length);
  const seen = new Set<string>();
  const results: SubjectRecommendation[] = [];
  for (const block of section.split(/<dl\b/i).slice(1)) {
    const id = block.match(new RegExp(`https://${kind}\\.douban\\.com/subject/(\\d+)/`))?.[1];
    const title = cleanText(block.match(/<dd[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? '');
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const rating = cleanText(block.match(/class=["']subject-rate["'][^>]*>([\s\S]*?)<\//i)?.[1] ?? '');
    results.push({ id, title, rating: rating || '-', url: `https://${kind}.douban.com/subject/${id}/` });
    if (results.length >= 10) break;
  }
  return results;
}

export interface SubjectReviewItem {
  id: string;
  user: string;
  /** Reviewer stars, 0 when not rated. */
  rating: number;
  votes: number;
  time: string;
  content: string;
  url: string;
}

export interface SubjectCommentItem extends SubjectReviewItem {
  avatar: string;
}

export interface SubjectPaginatedResult<T> extends PartialRead {
  items: T[];
  total: number;
}

export interface SubjectRatingStats extends PartialRead {
  value: number;
  count: number;
  stars: number[];
  wish_count: number;
  done_count: number;
  doing_count: number;
  type_ranks: Array<{ type: string; rank: number }>;
  missing?: 'rating' | 'distribution';
}

function normalizeSubjectId(value: string, kind: SubjectKind): string {
  const id = value.trim();
  if (!/^\d+$/.test(id)) {
    throw new Error(`${kind === 'book' ? '书籍' : '电影'} ID 必须是纯数字`);
  }
  return id;
}

function mobileReferer(kind: SubjectKind, id: string): string {
  return `https://m.douban.com/${kind}/subject/${id}/`;
}

function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

const POST_LABELS = { reviews: '长评', interests: '短评', annotations: '读书笔记' };
type PostHeader = Pick<SubjectReviewItem, 'id' | 'user' | 'time'>;

/** All three endpoints use the same envelope. Keep valid rows, never mistake
 * a page of unrecognizable data for the end of the list. */
export async function readPostPage<T>(
  kind: SubjectKind, subjectId: string, key: keyof typeof POST_LABELS, start: number, limit: number,
  parse: (row: Record<string, unknown>, post: PostHeader) => T | null
): Promise<SubjectPaginatedResult<T>> {
  const id = normalizeSubjectId(subjectId, kind);
  if (!Number.isInteger(start) || start < 0) throw new Error('start 必须是非负整数');
  if (!Number.isInteger(limit) || limit <= 0) return { items: [], total: 0 };
  const label = POST_LABELS[key];
  const order = key === 'interests' ? '&order_by=hot' : '';
  const url = `https://m.douban.com/rexxar/api/v2/${kind}/${id}/${key}?count=${limit}&start=${start}${order}`;
  const data = await fetchJson<unknown>(url, { Referer: mobileReferer(kind, id) });
  if (!isRecord(data)) throw new ResponseSchemaError(`${label}接口返回格式异常`, url);
  const rows = data[key];
  if (!Array.isArray(rows)) throw new ResponseSchemaError(`${label}接口返回格式异常`, url);

  const items: T[] = [];
  for (const row of rows) {
    if (!isRecord(row) || (typeof row.id !== 'string' && typeof row.id !== 'number')) continue;
    const postId = String(row.id);
    if (!/^\d+$/.test(postId)) continue;
    const user = isRecord(row.user) ? cleanText(row.user.name) : '';
    const item = parse(row, { id: postId, user: user || '匿名', time: cleanText(row.create_time) });
    if (item !== null) items.push(item);
  }
  const total = typeof data.total === 'number' && data.total >= 0 ? countOf(data.total) : rows.length;
  if (!items.length && (rows.length || start < total)) throw new ResponseSchemaError(`${label}接口未返回有效条目`, url);
  if (items.length === rows.length) return { items, total };
  return { items, total, partial: true, warnings: [`${label}中有 ${rows.length - items.length} 条无法解析`] };
}

export function getSubjectReviews(kind: SubjectKind, subjectId: string, start = 0, limit = 20): Promise<SubjectPaginatedResult<SubjectReviewItem>> {
  return readPostPage(kind, subjectId, 'reviews', start, limit, (row, post) => {
    const title = cleanText(row.title);
    const summary = cleanParagraphs(row.abstract);
    if (!title && !summary) return null;
    return {
      ...post, rating: isRecord(row.rating) ? countOf(row.rating.value) : 0,
      votes: countOf(row.useful_count), content: `【${title || '无标题'}】${summary}`,
      url: `https://${kind}.douban.com/review/${post.id}/`
    };
  });
}

/**
 * Get short comments for a movie or book from Douban's mobile API.
 * The order parameter remains for compatibility and only accepts hot sorting.
 */
export async function getSubjectComments(
  kind: SubjectKind,
  subjectId: string,
  orderBy: 'hot' = 'hot',
  start = 0,
  count = 20
): Promise<SubjectPaginatedResult<SubjectCommentItem>> {
  if (orderBy !== 'hot') throw new Error('短评目前仅支持热门排序');
  return readPostPage(kind, subjectId, 'interests', start, count, (row, post) => {
    const content = cleanText(row.comment);
    if (!content) return null;
    return {
      ...post, content,
      avatar: isRecord(row.user) ? cleanText(row.user.avatar) : '',
      rating: isRecord(row.rating) && typeof row.rating.value === 'number' ? row.rating.value : 0,
      votes: countOf(row.vote_count),
      url: `https://www.douban.com/doubanapp/dispatch?uri=/${kind}/${subjectId.trim()}/interest/${post.id}`
    };
  });
}

/**
 * Get rating distribution and collection counts for a movie or book.
 */
export async function getSubjectRatingStats(
  kind: SubjectKind,
  subjectId: string
): Promise<SubjectRatingStats> {
  const id = normalizeSubjectId(subjectId, kind);

  const base = `https://m.douban.com/rexxar/api/v2/${kind}/${id}`;
  const headers = { Referer: mobileReferer(kind, id) };
  const [distribution, score] = await Promise.allSettled([
    fetchJson<unknown>(`${base}/rating?for_mobile=1`, headers).then(data => {
      if (!isRecord(data) || !Array.isArray(data.stats) || (data.stats.length !== 5 && data.stats.length !== 0)
        || !data.stats.every(value => Number.isFinite(value) && value >= 0 && value <= 1)) {
        throw new ResponseSchemaError('评分分布接口返回格式异常', `${base}/rating`);
      }
      const ranks = Array.isArray(data.type_ranks) ? data.type_ranks : [];
      const values = data.stats;
      return {
        stars: Array.from({ length: 5 }, (_, i) => Math.round((values[i] ?? 0) * 1000) / 10),
        wish_count: countOf(data.wish_count), done_count: countOf(data.done_count), doing_count: countOf(data.doing_count),
        type_ranks: ranks.filter(isRecord).flatMap(({ type, rank }) =>
          typeof type === 'string' && typeof rank === 'number' && Number.isFinite(rank) ? [{ type, rank }] : [])
      };
    }),
    fetchJson<unknown>(`${base}?for_mobile=1`, headers).then(data => {
      if (!isRecord(data) || (!isRecord(data.rating) && !data.title)) {
        throw new ResponseSchemaError('详情评分接口返回格式异常', base);
      }
      const rating = isRecord(data.rating) ? data.rating : {};
      return { value: typeof rating.value === 'number' && Number.isFinite(rating.value) ? rating.value : 0, count: countOf(rating.count) };
    })
  ]);
  if (distribution.status === 'rejected' && score.status === 'rejected') {
    const errors = [distribution.reason, score.reason];
    const cause = errors.find(error => error?.status === 429 || error?.code === 'CHALLENGE') ?? score.reason;
    throw new AggregateError(errors, `获取${kind === 'book' ? '书籍' : '电影'}评分统计失败`, { cause });
  }

  // Preserve the numeric fields expected by existing scripts, but distinguish
  // missing data from a real zero for both human and JSON consumers.
  return {
    ...(score.status === 'fulfilled' ? score.value : {
      value: 0, count: 0, partial: true, missing: 'rating', warnings: [readWarning('总评分和评价人数读取失败', score.reason)]
    }),
    ...(distribution.status === 'fulfilled' ? distribution.value : {
      stars: [0, 0, 0, 0, 0], wish_count: 0, done_count: 0, doing_count: 0, type_ranks: [],
      partial: true, missing: 'distribution', warnings: [readWarning('评分分布和收藏统计读取失败', distribution.reason)]
    })
  };
}
