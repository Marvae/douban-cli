import { BASE, HttpClient, ResponseSchemaError, cleanText, fetchJson, isRecord } from './common.js';
import { parseMovieVendors } from './movie.js';

export interface Series {
  id: string;
  title: string;
  url: string;
  episodes_count: number | null;
  episodes_info: string;
  last_episode_number?: number;
  genres: string[];
  vendors: string[];
  premiere: string;
  names: string[];
  country?: string;
}

export interface Airing {
  date: string;
  time: string;
  episodes: number[];
}

const countries: Record<string, string> = {
  中国大陆: 'CN', 中国台湾: 'TW', 中国香港: 'HK', 韩国: 'KR', 日本: 'JP', 美国: 'US', 英国: 'GB'
};

function episodeNumber(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Calendar reads need neither the user's session nor recommendations. */
export async function getSeries(id: string): Promise<Series> {
  if (!/^\d+$/.test(id)) throw new Error('剧集 ID 必须是纯数字');
  const url = `https://m.douban.com/rexxar/api/v2/tv/${id}`;
  const data = await fetchJson<unknown>(url, { Referer: `https://m.douban.com/movie/subject/${id}/` });
  if (!isRecord(data) || String(data.id) !== id || !cleanText(data.title)) throw new ResponseSchemaError('剧集详情格式异常', url);
  if (data.type !== 'tv' && data.is_tv !== true) throw new Error(`${id} 不是剧集`);
  const title = cleanText(data.title);
  const names = [data.original_title, title, ...(Array.isArray(data.aka) ? data.aka : [])].map(cleanText).filter(Boolean);
  const total = episodeNumber(data.episodes_count);
  const latest = episodeNumber(data.last_episode_number);
  const premiere = Array.isArray(data.pubdate) ? cleanText(data.pubdate[0]).match(/^\d{4}-\d{2}-\d{2}/)?.[0] : undefined;
  return {
    id, title, names, url: `${BASE}/subject/${id}/`, premiere: premiere ?? '',
    country: Array.isArray(data.countries) ? countries[cleanText(data.countries[0])] : undefined,
    episodes_count: total ?? null, episodes_info: cleanText(data.episodes_info),
    last_episode_number: total && latest && latest > total ? undefined : latest,
    genres: Array.isArray(data.genres) ? data.genres.map(cleanText).filter(Boolean) : [],
    vendors: parseMovieVendors(data.vendors, data.linewatches).map(vendor => vendor.name)
  };
}

// Only public show names and TVmaze IDs leave the client. Never send Douban headers.
const tvmaze = new HttpClient({ maxAttempts: 1, timeoutMs: 12000 });
const api = 'https://api.tvmaze.com';
const seasonSuffix = /\s+(?:season|part|s)\s*\d+$/i;
const key = (value: unknown) => cleanText(value).replace(seasonSuffix, '').toLowerCase();
let beijing: Intl.DateTimeFormat;
export function beijingTime(date: Date): string {
  beijing ??= new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  });
  return beijing.format(date);
}

/** TVmaze groups seasons together. Use the first episode's local air date to
 * identify the season, not the show's combined weekly schedule or status. */
export async function getSchedule(series: Series) {
  if (!series.premiere) throw new Error('豆瓣缺少首播日期，无法核对季数');
  const english = series.names.filter(name => /^[a-z]/i.test(name));
  const query = key(english.find(name => seasonSuffix.test(name)) ?? english[0] ?? series.title);
  const searchUrl = `${api}/search/shows?q=${encodeURIComponent(query)}`;
  const results = await tvmaze.getJson<unknown>(searchUrl);
  if (!Array.isArray(results)) throw new ResponseSchemaError('TVmaze 搜索格式异常', searchUrl);
  const names = new Set(series.names.map(key));
  const candidates = results.flatMap(row => {
    if (!isRecord(row) || !isRecord(row.show)) return [];
    const show = row.show;
    const network = isRecord(show.network) ? show.network : show.webChannel;
    const country = isRecord(network) && isRecord(network.country) ? network.country.code : null;
    if (series.country && country && country !== series.country) return [];
    if (!names.has(key(show.name)) && show.premiered !== series.premiere) return [];
    return Number.isSafeInteger(show.id) ? [show] : [];
  });
  const sameDate = candidates.filter(show => show.premiered === series.premiere);
  const matches = sameDate.length ? sameDate : candidates;
  if (matches.length !== 1) throw new Error(matches.length ? '同名剧集无法区分' : 'TVmaze 未找到可核对的剧集');
  const id = matches[0].id;
  const url = `${api}/shows/${id}?embed[]=episodes&embed[]=akas`;
  const data = await tvmaze.getJson<unknown>(url);
  if (!isRecord(data) || data.id !== id || !isRecord(data._embedded) || !Array.isArray(data._embedded.episodes)) {
    throw new ResponseSchemaError('TVmaze 分集格式异常', url);
  }
  const { episodes, akas } = data._embedded;
  if (!names.has(key(data.name)) && !(Array.isArray(akas) && akas.some(aka => isRecord(aka) && names.has(key(aka.name))))) {
    throw new Error('TVmaze 剧名与豆瓣不符');
  }
  const first = episodes.filter(ep => isRecord(ep) && ep.number === 1 && ep.airdate === series.premiere);
  if (first.length !== 1 || !Number.isInteger(first[0].season)) throw new Error('首播日期不符，无法核对季数');
  const season = Number(first[0].season);
  const slots = new Map<string, Airing>();
  const undated: number[] = [];
  const numbers = new Set<number>();
  let highest = 0;
  for (const ep of episodes) {
    if (!isRecord(ep) || ep.season !== season || typeof ep.number !== 'number' || !Number.isSafeInteger(ep.number) || ep.number < 1) continue;
    numbers.add(ep.number);
    highest = Math.max(highest, ep.number);
    const timestamp = typeof ep.airstamp === 'string' ? Date.parse(ep.airstamp) : NaN;
    if (!Number.isFinite(timestamp)) {
      undated.push(ep.number);
      continue;
    }
    const stamp = beijingTime(new Date(timestamp));
    const [date, time] = stamp.split(' ');
    const slot = slots.get(stamp) ?? { date, time, episodes: [] };
    slot.episodes.push(ep.number);
    slots.set(stamp, slot);
  }
  if (!slots.size) throw new Error('暂无分集播出时间');
  const airings = [...slots.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, slot]) => slot);
  const channel = isRecord(data.network) ? data.network : data.webChannel;
  const platform = isRecord(channel) ? cleanText(channel.name) : '';
  return {
    season, platform: platform === 'Tencent QQ' ? '腾讯视频' : platform,
    source: `https://www.tvmaze.com/shows/${id}`, airings, undated,
    // Future episodes may not be listed yet. Only count holes inside the known range.
    gaps: highest - numbers.size
  };
}
