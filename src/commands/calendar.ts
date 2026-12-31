import { Command } from 'commander';
import { beijingTime, getSchedule, getSeries, type Airing, type Series } from '../api/calendar.js';
import { getUserCollectionPageWithSession } from '../api/collection.js';
import { isReadBlocked } from '../api/common.js';
import { CliArgumentError, printWarnings, withErrorHandler } from '../utils/error.js';
import { parsePositiveIntAtMost } from '../utils/parsing.js';
import { sleep } from '../utils/timing.js';
import { withSpinner } from '../ui/spinner.js';
import { resolveCollectionTarget } from './collection.js';
import { resolveSubject } from './resolve.js';

interface CalendarItem extends Omit<Series, 'names' | 'country'> {
  airings: Airing[];
  schedule_status: 'available' | 'partial' | 'unavailable';
  platform?: string;
  season?: number;
  source?: string;
  regular_slot?: string;
  final_date?: string;
}

const day = (date: string) => `周${'日一二三四五六'[new Date(date).getUTCDay()]}`;

/** Use the first airing per day so double premieres don't distort a regular slot. */
function regularSlot(airings: Airing[]): string | undefined {
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const { date, time } of airings) {
    if (seen.has(date)) continue;
    if (time !== airings[0].time) return undefined;
    seen.add(date);
    counts.set(day(date), (counts.get(day(date)) ?? 0) + 1);
  }
  if (!counts.size || [...counts.values()].some(count => count < 2)) return undefined;
  return `${[...counts.keys()].join('、')} ${airings[0].time}`;
}

function windowDates(from: string, days: number) {
  const start = Date.parse(from);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== from) {
    throw new CliArgumentError('--from 需要有效日期 YYYY-MM-DD');
  }
  return Array.from({ length: days }, (_, i) => new Date(start + i * 86400000).toISOString().slice(0, 10));
}

function episodeUnit(item: CalendarItem) {
  return item.genres.some(genre => ['真人秀', '脱口秀', '综艺'].includes(genre)) ? '期' : '集';
}

function progressLabel(item: CalendarItem) {
  const { episodes_info: info, episodes_count: total, last_episode_number: latest } = item;
  const match = info.match(/^更新至\s*第?\s*([1-9]\d*)\s*([集期])$/);
  if (info && !match) return total ? `${info} · 共 ${total} ${episodeUnit(item)}` : info;
  const unit = match?.[2] ?? episodeUnit(item);
  const current = match ? Number(match[1]) : latest;
  if (!current) return total ? `共 ${total} ${unit}` : '';
  return total && current <= total ? `更新至 ${current}/${total} ${unit}` : `更新至第 ${current} ${unit}`;
}

function render(items: CalendarItem[], dates: string[], today: string) {
  console.log(`\n📅 追剧日历 · ${dates[0]} 至 ${dates.at(-1)} · 北京时间`);
  for (const item of items) {
    const platforms = new Set(item.vendors);
    if (item.platform) platforms.add(item.platform);
    const info = [item.genres.join(' / '), progressLabel(item), [...platforms].join(' / '),
      item.regular_slot && `本季常规 ${item.regular_slot}`, item.final_date && `本季最后一${episodeUnit(item)} ${item.final_date}`,
      item.schedule_status === 'available' && !item.airings.length && !item.final_date && '本时段暂无排期'];
    console.log(`《${item.title}》 ${info.filter(Boolean).join(' · ')}`);
  }
  const hasAirings = items.some(item => item.airings.length);
  for (const date of hasAirings ? dates : []) {
    const events = items.flatMap(item => item.airings.filter(slot => slot.date === date).map(slot =>
      `${slot.time} 《${item.title}》第 ${slot.episodes.join('、')} ${episodeUnit(item)}`)).sort();
    console.log(`${date.slice(5)} ${day(date)}${date === today ? ' 今天' : ''}  ${events.join('；') || '暂无排期'}`);
  }
  console.log('\nTVmaze 参考排期（https://www.tvmaze.com/ · CC BY-SA 4.0），不区分会员档位，以平台公告为准。');
}

export function registerCalendarCommand(program: Command): void {
  program.command('calendar [subjects...]')
    .helpGroup('电影:')
    .description('追剧日历：按 ID、链接或剧名查豆瓣更新进度、平台和 TVmaze 参考排期（北京时间）')
    .option('--watching', '读取默认用户或登录账号的在看列表，向 TVmaze 查询剧名（不发送账号信息）')
    .option('-n, --limit <n>', '在看条数（最多 10）', '5')
    .option('--from <date>', '起始日 YYYY-MM-DD，默认今天')
    .option('--days <n>', '天数（最多 14）', '7')
    .option('--json', '含每部作品的 schedule_status；排期缺失或不完整时标记 partial，退出码 2')
    .action(withErrorHandler({ command: 'calendar', suggestion: '可用 douban calendar <剧集ID> 或 douban calendar --watching' }, async (subjects: string[], opts) => {
      if (Boolean(opts.watching) === Boolean(subjects.length)) throw new CliArgumentError('请提供剧名、条目链接或 ID，或单独使用 --watching');
      if (subjects.length > 10) throw new CliArgumentError('一次最多查询 10 部剧');
      const now = beijingTime(new Date());
      const today = now.slice(0, 10);
      const dates = windowDates(opts.from ?? today, parsePositiveIntAtMost(opts.days, '--days', 7, 14));
      const warnings: string[] = [];
      let userId: string | undefined;
      if (opts.watching) {
        const count = parsePositiveIntAtMost(opts.limit, '--limit', 5, 10);
        const target = await resolveCollectionTarget(undefined, !opts.json);
        userId = target.userId;
        if (target.configured && !opts.json) console.log(`在看列表 · 默认用户 ${userId}`);
        const page = await getUserCollectionPageWithSession({ kind: 'movie', userId, status: 'do', count }, target.cookies);
        warnings.push(...page.warnings);
        if (page.nextStart !== null) warnings.push(`仅查询最近 ${page.items.length} 条在看记录`);
        subjects = page.interrupted ? [] : page.items.map(item => item.id);
      }
      const items: CalendarItem[] = [];
      const seen = new Set<string>();
      let pause = Boolean(opts.watching);
      for (const subject of new Set(subjects)) {
        if (pause) await withSpinner('正在读取追剧日历…', () => sleep(3000), !opts.json);
        pause = true;
        let label = subject.split(/[?#]/)[0];
        try {
          const { id, searched } = opts.watching ? { id: subject, searched: false }
            : await resolveSubject('movie', subject, Boolean(opts.json));
          if (seen.has(id)) continue;
          seen.add(id);
          if (searched) await sleep(3000);
          const series = await getSeries(id);
          const { title, url, episodes_count, episodes_info, premiere, genres, vendors, last_episode_number } = series;
          const item: CalendarItem = {
            id, title, url, episodes_count, episodes_info, premiere, genres, vendors, last_episode_number,
            schedule_status: 'unavailable', airings: []
          };
          items.push(item);
          if (!opts.json) label = `《${title}》`;
          const { airings, undated, gaps, ...schedule } = await withSpinner(`正在查询《${title}》排期…`, () => getSchedule(series), !opts.json);
          Object.assign(item, schedule);
          item.schedule_status = gaps || undated.length ? 'partial' : 'available';
          item.airings = airings.filter(slot => dates.includes(slot.date));
          if (gaps) warnings.push(`《${title}》已公布的集号中缺少 ${gaps} 集，排期可能不完整`);
          if (undated.length) warnings.push(`《${title}》第 ${undated.join('、')} 集缺少播出时间，排期可能不完整`);
          if (item.schedule_status === 'partial') continue;
          item.regular_slot = regularSlot(airings);
          const last = airings.at(-1)!;
          if (episodes_count && last.episodes.includes(episodes_count) && `${last.date} ${last.time}` <= now) item.final_date = last.date;
        } catch (error) {
          if (!opts.watching && subjects.length === 1 && !items.length) throw error;
          const message = error instanceof Error ? error.message : String(error);
          warnings.push(!opts.json && message === 'TVmaze 未找到可核对的剧集'
            ? `没查到${label}的播出时间` : `${label}：${message}`);
          if (isReadBlocked(error)) {
            warnings.push('请求受限，已停止后续查询');
            break;
          }
        }
      }
      printWarnings(warnings);
      if (opts.json) {
        console.log(JSON.stringify({ from: dates[0], to: dates.at(-1), timezone: 'Asia/Shanghai', userId,
          source: 'TVmaze', license: 'https://creativecommons.org/licenses/by-sa/4.0/', items, partial: !!warnings.length, warnings }, null, 2));
      } else if (items.length) render(items, dates, today);
      else console.log(warnings.length ? '暂时无法获取排期' : '暂无在看记录');
      if (warnings.length) process.exitCode = 2;
    }));
}
