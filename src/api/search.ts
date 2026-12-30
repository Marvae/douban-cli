import {
  cleanText,
  fetchJson,
  isRecord,
  normalizeTitle,
  PAGE_DELAY_MS,
  ResponseSchemaError,
  withOptionalSession,
  type SessionReadOptions
} from './common.js';
import type { SubjectKind } from './subject.js';
import { sleep } from '../utils/timing.js';

export interface SearchItem {
  id: string;
  title: string;
  rating: string;
  rating_count: number;
  year?: string;
  /** `tv` for series. */
  type?: 'movie' | 'tv';
  url: string;
  cover?: string;
  /** card_subtitle, e.g. 中国大陆 / 剧情 / 陈凯歌 / 张国荣. */
  meta?: string;
}

export interface SubjectSearchResult {
  id: string;
  title: string;
  /** movie, tv or book. */
  type: string;
  year?: string;
  rating: string;
  rating_count: number;
  /** card_subtitle, e.g. 中国大陆 / 剧情 / 陈凯歌 or 作者 / 2020 / 出版社. */
  subtitle: string;
  cover?: string;
  url: string;
}

export interface SearchReadOptions extends SessionReadOptions {
  /** Title resolution inspects one complete page, even if some hits are duplicates. */
  firstPageOnly?: boolean;
  page?: { total?: number; nextStart?: number | null };
}

const PAGE_SIZE = 20;

function parseSearchItem(kind: SubjectKind, item: unknown): SubjectSearchResult | null {
  if (!isRecord(item) || !isRecord(item.target)) return null;
  const type = typeof item.target_type === 'string' ? item.target_type : '';
  const accepted = kind === 'movie' ? type === 'movie' || type === 'tv' : type === 'book';
  const { target } = item;
  const id = String(target.id ?? '');
  const title = typeof target.title === 'string' ? normalizeTitle(target.title, kind) : '';
  if (!accepted || !/^\d+$/.test(id) || !title) return null;
  const rating = isRecord(target.rating) ? target.rating : {};
  return {
    id,
    title,
    type,
    year: typeof target.year === 'string' && target.year ? target.year : undefined,
    // Douban reports unrated titles as 0.
    rating: typeof rating.value === 'number' && rating.value > 0 ? rating.value.toFixed(1) : '-',
    rating_count: typeof rating.count === 'number' ? rating.count : 0,
    subtitle: typeof target.card_subtitle === 'string' ? cleanText(target.card_subtitle) : '',
    cover: typeof target.cover_url === 'string' ? target.cover_url : undefined,
    url: `https://${kind}.douban.com/subject/${id}/`
  };
}

/**
 * Movie (including series) or book search through the mobile API. A failure
 * after the first page keeps what was read and adds a warning.
 */
export async function searchSubjects(
  kind: SubjectKind,
  keyword: string,
  start = 0,
  limit = 20,
  options: SearchReadOptions = {}
): Promise<SubjectSearchResult[]> {
  const query = keyword.trim();
  if (!query) throw new Error('搜索关键词不能为空');
  if (!Number.isInteger(start) || start < 0) throw new Error('start 必须是非负整数');
  if (!Number.isInteger(limit) || limit <= 0) return [];

  const results: SubjectSearchResult[] = [];
  const seen = new Set<string>();
  let cursor = start;
  while (results.length < limit) {
    if (cursor > start) await sleep(PAGE_DELAY_MS);
    const url = `https://m.douban.com/rexxar/api/v2/search/${kind}?q=${encodeURIComponent(query)}&start=${cursor}&count=${PAGE_SIZE}`;
    try {
      const data = await withOptionalSession(options, (session) => fetchJson<unknown>(url, {
        Referer: `https://m.douban.com/search/?query=${encodeURIComponent(query)}&type=${kind}`,
        ...session
      }));
      if (!isRecord(data) || !Array.isArray(data.items) || typeof data.total !== 'number'
        || !Number.isSafeInteger(data.total) || data.total < 0) {
        throw new ResponseSchemaError('搜索接口返回格式异常', url);
      }
      if (data.items.length === 0) {
        if (typeof data.banned === 'string' && data.banned.trim()) {
          throw new Error(`豆瓣未返回这个关键词的搜索结果：${cleanText(data.banned)}`);
        }
        if (cursor < data.total) throw new ResponseSchemaError('搜索结果页为空，但仍有未读取的条目', url);
        if (options.page) options.page.total = data.total;
        break;
      }

      // The upstream cursor counts raw rows, including duplicates and other kinds.
      let parsed = false;
      let consumed = 0;
      for (const row of data.items) {
        consumed++;
        const hit = parseSearchItem(kind, row);
        if (!hit) continue;
        parsed = true;
        if (seen.has(hit.id)) continue;
        seen.add(hit.id);
        results.push(hit);
        if (results.length === limit) break;
      }
      if (!parsed) throw new ResponseSchemaError('搜索结果页未解析出预期条目', url);
      cursor += consumed;
      if (options.page) options.page.total = data.total;
      if (options.firstPageOnly || cursor >= data.total) break;
    } catch (error) {
      if (results.length === 0) throw error;
      options.warnings?.push(`后续搜索结果读取失败，结果可能不完整：${error instanceof Error ? error.message : String(error)}`);
      break;
    }
  }
  if (options.page) options.page.nextStart = cursor < (options.page.total ?? 0) ? cursor : null;
  return results;
}

export async function searchMovies(
  keyword: string,
  start = 0,
  limit = 20,
  options: SearchReadOptions = {}
): Promise<SearchItem[]> {
  const results = await searchSubjects('movie', keyword, start, limit, options);
  return results.map((item) => ({
    id: item.id,
    title: item.title,
    rating: item.rating,
    rating_count: item.rating_count,
    year: item.year,
    type: item.type === 'tv' ? 'tv' : 'movie',
    url: item.url,
    cover: item.cover,
    meta: item.subtitle || undefined
  }));
}
