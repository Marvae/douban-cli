import { cleanText, fetchJson, isRecord, normalizeTitle, ResponseSchemaError } from './common.js';

const TRENDING_COLLECTIONS = {
  all: 'subject_real_time_hotest',
  movie: 'movie_real_time_hotest',
  tv: 'tv_real_time_hotest'
};

const WEEKLY_COLLECTIONS = {
  movie: 'movie_weekly_best',
  tv: 'tv_chinese_best_weekly',
  'tv-global': 'tv_global_best_weekly',
  show: 'show_chinese_best_weekly',
  'show-global': 'show_global_best_weekly'
};

export type TrendingChart = keyof typeof TRENDING_COLLECTIONS;
export type WeeklyChart = keyof typeof WEEKLY_COLLECTIONS;
export type ChartResult = Awaited<ReturnType<typeof getRankedChart>>;
export type ChartItem = ChartResult['items'][number];

/** The charts' own sizes; Douban returns no more than these. */
export const TRENDING_LIMIT = 20;
export const WEEKLY_LIMIT = 10;

const SUBJECT_HOSTS: Record<string, string> = {
  movie: 'movie.douban.com',
  tv: 'movie.douban.com',
  book: 'book.douban.com',
  music: 'music.douban.com'
};

function trendOf(item: Record<string, unknown>): string {
  if (item.is_new === true) return 'new';
  const changed = typeof item.rank_value_changed === 'number' && Number.isFinite(item.rank_value_changed)
    ? Math.abs(Math.trunc(item.rank_value_changed))
    : 0;
  if (item.trend_up === true && changed > 0) return `up ${changed}`;
  if (item.trend_down === true && changed > 0) return `down ${changed}`;
  return 'stay';
}

function subjectUrl(type: string, id: string, fallback: unknown): string {
  const host = SUBJECT_HOSTS[type];
  if (host) return `https://${host}/subject/${id}/`;
  return typeof fallback === 'string' && /^https:\/\/([\w-]+\.)*douban\.com\//.test(fallback) ? fallback : '';
}

function parseChartItem(item: unknown, index: number) {
  if (!isRecord(item)) return null;
  const id = String(item.id ?? '');
  const type = typeof item.type === 'string' ? item.type : '';
  const title = normalizeTitle(item.title, type);
  if (!/^\d+$/.test(id) || !title) return null;
  const score = isRecord(item.rating) ? item.rating.value : undefined;
  const rated = typeof score === 'number' && Number.isFinite(score) && score > 0;
  const rank = typeof item.rank_value === 'number' && item.rank_value > 0
    ? Math.trunc(item.rank_value)
    : typeof item.rank === 'number' && item.rank > 0 ? Math.trunc(item.rank) : index + 1;
  const cover = isRecord(item.cover) && typeof item.cover.url === 'string'
    ? item.cover.url
    : isRecord(item.pic) && typeof item.pic.normal === 'string' ? item.pic.normal : '';
  const heat = typeof item.score === 'number' && Number.isFinite(item.score) && item.score > 0
    ? Math.trunc(item.score)
    : undefined;
  return {
    rank,
    id,
    title,
    type,
    type_name: cleanText(item.type_name),
    year: typeof item.year === 'string' || typeof item.year === 'number' ? String(item.year) : '',
    rating: rated ? score.toFixed(1) : '-',
    rating_note: rated ? '' : cleanText(item.null_rating_reason),
    ...(heat !== undefined ? { heat } : {}),
    trend: trendOf(item),
    meta: cleanText(item.card_subtitle),
    url: subjectUrl(type, id, item.url),
    cover
  };
}

/** "每周五更新；关注榜单…" → "每周五更新". */
function scheduleOf(description: unknown): string {
  const first = typeof description === 'string' ? cleanText(description).split(/[；;。，,]/)[0] ?? '' : '';
  return /^每.{1,6}更新$/.test(first) ? first : '';
}

async function getRankedChart(chart: string, collection: string, limit: number, maximum: number) {
  if (!Number.isInteger(limit) || limit <= 0) throw new Error('limit 必须是正整数');
  const url = `https://m.douban.com/rexxar/api/v2/subject_collection/${collection}/items?start=0&count=${Math.min(limit, maximum)}`;
  const data = await fetchJson<unknown>(url, { Referer: `https://m.douban.com/subject_collection/${collection}` });
  if (!isRecord(data) || !Array.isArray(data.subject_collection_items)) {
    throw new ResponseSchemaError('榜单接口返回格式异常', url);
  }
  const items = data.subject_collection_items.map((row, index) => {
    const item = parseChartItem(row, index);
    if (!item) throw new ResponseSchemaError('榜单包含无效条目', url);
    return item;
  });
  if (items.length === 0) throw new ResponseSchemaError('榜单没有返回条目', url);
  const meta = isRecord(data.subject_collection) ? data.subject_collection : {};
  return {
    chart,
    name: typeof meta.name === 'string' && meta.name ? cleanText(meta.name) : '豆瓣榜单',
    schedule: scheduleOf(meta.description),
    updated_at: typeof meta.updated_at === 'string' ? meta.updated_at : '',
    items: items.slice(0, limit)
  };
}

/** Douban's real-time hot chart (实时热门), refreshed hourly. */
export async function getTrending(chart: TrendingChart = 'all', limit = TRENDING_LIMIT): Promise<ChartResult> {
  const result = await getRankedChart(chart, TRENDING_COLLECTIONS[chart], limit, TRENDING_LIMIT);
  return { ...result, schedule: '每小时更新' };
}

/** A weekly 口碑榜: films, or Chinese or global series and variety shows. */
export async function getWeeklyChart(chart: WeeklyChart = 'movie', limit = WEEKLY_LIMIT): Promise<ChartResult> {
  return getRankedChart(chart, WEEKLY_COLLECTIONS[chart], limit, WEEKLY_LIMIT);
}
