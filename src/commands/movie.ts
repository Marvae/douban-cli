import { Command, Option } from 'commander';
import { GENRES, getComing, getEpisode, getHot, getMovieDetail, getNowShowing, getRank, getTop250, type MovieDetail } from '../api/movie.js';
import { searchMovies } from '../api/search.js';
import { getTrending, getWeeklyChart, TRENDING_LIMIT, WEEKLY_LIMIT, type ChartItem, type ChartResult, type WeeklyChart } from '../api/charts.js';
import { getOptionalSessionCookies } from '../auth/index.js';
import { CliArgumentError, printWarnings, withErrorHandler } from '../utils/error.js';
import { parsePositiveInt, parsePositiveIntAtMost } from '../utils/parsing.js';
import { withSpinner } from '../ui/spinner.js';
import { compactNumber, formatTrend, idColumn, renderTable, type TableColumn } from '../ui/output.js';
import { resolveSubject } from './resolve.js';
import { registerSearch, registerSubjectCommands, registerTop250 } from './subject.js';

const TV_TAGS = ['热门', '美剧', '英剧', '日剧', '韩剧', '国产剧', '综艺', '最新'];
const genres = Object.keys(GENRES).join('、');

function normalizeDate(value: string): string {
  const match = value.match(/(\d{1,2})月(\d{1,2})日?/) ?? value.match(/\d{4}[-/.](\d{1,2})[-/.](\d{1,2})/);
  return match ? `${match[1].padStart(2, '0')}-${match[2].padStart(2, '0')}` : value.trim() || '-';
}

function normalizeYear(value?: string): string {
  return value?.match(/(19|20)\d{2}/)?.[0] ?? '-';
}

function renderMovies<T extends { id: string; title: string }>(items: T[], heading: string, columns: TableColumn<T>[]) {
  console.log(`\n${heading}\n`);
  renderTable(items, [
    { header: '#', value: (_, i) => String(i + 1), minWidth: 2 },
    { header: '片名', value: item => item.title, minWidth: 18 },
    ...columns,
    idColumn()
  ]);
}

interface ListOptions { limit: string; json?: boolean; meta?: boolean }

async function showList<T extends { id: string; title: string }>(
  opts: ListOptions, heading: string,
  read: (limit: number, warnings: string[]) => Promise<T[]>, columns: TableColumn<T>[]
) {
  const limit = parsePositiveInt(opts.limit, '--limit', 20);
  const warnings: string[] = [];
  const items = await withSpinner(`正在获取${heading}...`, () => read(limit, warnings), !opts.json);
  const partial = warnings.length > 0;
  printWarnings(warnings);
  if (partial) process.exitCode = 2;
  if (opts.json) console.log(JSON.stringify(opts.meta ? { items, partial, warnings } : items, null, 2));
  else renderMovies(items, heading, columns);
}

function showHot(type: 'movie' | 'tv', tag: string, opts: ListOptions, heading: string) {
  return showList(opts, heading, n => getHot(type, tag, n), [{ header: '评分', value: item => item.rating }]);
}

function showChart(result: ChartResult, weekly: boolean, json: boolean) {
  if (json) return console.log(JSON.stringify(result, null, 2));
  // The hourly chart's updated_at may lag its actual entries by several hours.
  const edition = weekly && result.updated_at ? `本期 ${result.updated_at.slice(0, 10)}` : '';
  const heading = [result.name, result.schedule, edition].filter(Boolean).join(' · ');
  console.log(`\n${weekly ? '📈' : '🔥'} ${heading}\n`);
  const columns: TableColumn<ChartItem>[] = [
    { header: '#', value: item => String(item.rank), minWidth: 2 },
    { header: '变化', value: item => formatTrend(item.trend) || '—' },
    { header: '片名', value: item => item.title, maxWidth: 24 }
  ];
  if (!weekly) columns.push({ header: '类型', value: item => item.type_name });
  columns.push({ header: '评分', value: item => item.rating });
  columns.push(weekly
    ? { header: '年份 / 地区', value: item => item.meta.split(' / ').slice(0, 2).join(' / '), maxWidth: 20 }
    : { header: '热度', value: item => compactNumber(item.heat) });
  renderTable(result.items, [...columns, idColumn()]);
}

export function registerMovieCommands(program: Command): void {
  const movie = (name: string) => program.command(name).helpGroup('电影:');
  const list = (command: Command, max?: number) => command
    .option('-n, --limit <n>', max ? `返回数量（最多 ${max}）` : '返回数量', String(max ?? 20))
    .option('--json', '以 JSON 输出');

  const hot = movie('hot').description('热门电影，加 --tv 看剧集')
    .option('--tv', '显示剧集而非电影')
    .option('-t, --tag <tag>', `按标签筛选（${TV_TAGS.join('/')}）`, '热门');
  list(hot).action(withErrorHandler({
    command: 'hot', options: `标签：${TV_TAGS.join('、')}`, suggestion: '可尝试：douban hot -t 热门'
  }, opts => showHot(opts.tv ? 'tv' : 'movie', opts.tag, opts, `🔥 热门${opts.tv ? '剧集' : '电影'} (${opts.tag})`)));

  const trending = movie('trending')
    .description('豆瓣实时热门（书影音综合，--movie / --tv 看分榜，每小时更新）')
    .option('--movie', '只看电影榜')
    .option('--tv', '只看电视榜（剧集和综艺）');
  list(trending, TRENDING_LIMIT).action(withErrorHandler({
    command: 'trending', suggestion: '可尝试：douban trending --tv'
  }, async opts => {
    if (opts.movie && opts.tv) throw new CliArgumentError('--movie 与 --tv 不能同时使用');
    const chart = opts.movie ? 'movie' : opts.tv ? 'tv' : 'all';
    const limit = parsePositiveIntAtMost(opts.limit, '--limit', TRENDING_LIMIT, TRENDING_LIMIT);
    const result = await withSpinner('正在获取实时热门...', () => getTrending(chart, limit), !opts.json);
    showChart(result, false, opts.json);
  }));

  list(movie('tv <tag>')).description('按标签看剧集（美剧/日剧/韩剧/国产剧/综艺…）')
    .addHelpText('after', `\n标签：${TV_TAGS.join('、')}`)
    .action(withErrorHandler(([tag]) => ({
      command: 'tv', target: `标签: ${tag || '未指定'}`, options: TV_TAGS.join('、'), suggestion: '可尝试：douban tv 美剧'
    }), (tag: string, opts) => {
      if (!TV_TAGS.includes(tag)) throw new CliArgumentError('不支持这个标签');
      return showHot('tv', tag, opts, `📺 ${tag}`);
    }));

  list(movie('rank <genre>')).description('各类型高分电影（科幻/动作/爱情/动画/悬疑…）')
    .addHelpText('after', `\n类型：${genres}`)
    .action(withErrorHandler(([genre]) => ({
      command: 'rank', target: `类型: ${genre || '未指定'}`, options: genres, suggestion: '可尝试：douban rank 科幻'
    }), (genre: string, opts) => {
      if (!Object.hasOwn(GENRES, genre)) throw new CliArgumentError('不支持这个类型');
      return showList(opts, `🏆 ${genre}片排行`, n => getRank(GENRES[genre], n), [
        { header: '年份', value: item => normalizeYear(item.release_date) },
        { header: '类型', value: item => item.types.join('/') || '-', minWidth: 14 },
        { header: '评分', value: item => item.rating },
        { header: '评价', value: item => compactNumber(item.rating_count) }
      ]);
    }));

  registerTop250(movie('top250'), 'movie', getTop250, (items, heading) => {
    console.log(`\n${heading}\n`);
    renderTable(items, [
      { header: '#', value: item => String(item.rank), minWidth: 3 },
      { header: '片名', value: item => item.title, minWidth: 14 },
      { header: '年份', value: item => item.year || '-', minWidth: 4 },
      { header: '评分', value: item => item.rating || '-', minWidth: 4 },
      { header: '导演', value: item => item.director, maxWidth: 20 },
      idColumn()
    ]);
  });

  const now = movie('now').description('正在热映（全国）')
    .addOption(new Option('--meta', 'JSON 附完整性和警告，中断时退出码 2').implies({ json: true }));
  list(now).action(withErrorHandler({ command: 'now', suggestion: '可尝试：douban now -n 10' },
    opts => showList(opts, '🍿 正在热映', getNowShowing, [
      { header: '评分', value: item => item.rating },
      { header: '上映', value: item => item.release_date }
    ])));

  list(movie('coming')).description('即将上映')
    .action(withErrorHandler({ command: 'coming', suggestion: '可尝试：douban coming -n 30' },
      opts => showList(opts, '📅 即将上映', getComing, [
        { header: '日期', value: item => normalizeDate(item.release_date) },
        { header: '类型', value: item => item.types.join('/') || '-', minWidth: 16 },
        { header: '地区', value: item => item.regions.join('/') || '-', minWidth: 10 },
        { header: '想看', value: item => compactNumber(item.wish_count) }
      ])));

  const weekly = movie('weekly')
    .description('一周口碑榜：电影，或 --tv 剧集、--show 综艺（加 --global 看全球/国外）')
    .option('--tv', '华语口碑剧集榜')
    .option('--show', '国内口碑综艺榜')
    .option('--global', '与 --tv / --show 同用：全球口碑剧集榜、国外口碑综艺榜');
  list(weekly, WEEKLY_LIMIT).action(withErrorHandler({ command: 'weekly', suggestion: '可尝试：douban weekly --tv' }, async opts => {
    if (opts.tv && opts.show) throw new CliArgumentError('--tv 与 --show 不能同时使用');
    if (opts.global && !opts.tv && !opts.show) throw new CliArgumentError('--global 需要与 --tv 或 --show 同用');
    const base = opts.tv ? 'tv' : opts.show ? 'show' : 'movie';
    const chart = (opts.global ? `${base}-global` : base) as WeeklyChart;
    const limit = parsePositiveIntAtMost(opts.limit, '--limit', WEEKLY_LIMIT, WEEKLY_LIMIT);
    const result = await withSpinner('正在获取口碑榜...', () => getWeeklyChart(chart, limit), !opts.json);
    showChart(result, true, opts.json);
  }));

  const search = movie('search <keyword>').description('搜索电影和剧集（关键词不能为空，已登录时复用本地登录态）');
  registerSearch(search, 'movie', searchMovies, (items, heading) => {
    renderMovies(items, heading, [
      { header: '类型', value: item => item.type === 'tv' ? '剧集' : '电影' },
      { header: '年份', value: item => normalizeYear(item.year) },
      { header: '评分', value: item => item.rating }
    ]);
    if (!items.length) console.log('未找到相关结果。');
  });

  movie('movie <id-or-title>')
    .description('按 ID、豆瓣链接或片名查评分、评价人数、演员、预告和相似推荐；剧集加 --episode 看单集')
    .addHelpText('after', '\n四位数字按片名查询，其他纯数字片名用 title:数字，指定条目用 id:数字。')
    .option('--episode <n>', '剧集的第 n 集：本集名称、播放时间、剧情简介；登录后含本集原名')
    .addOption(new Option('--media', '以 JSON 输出，给相似推荐附上海报和主创摘要').implies({ json: true }).conflicts('episode'))
    .option('--json', '以 JSON 输出')
    .action(withErrorHandler(([input]) => ({
      command: 'movie', target: `电影: ${String(input || '未指定').split(/[?#]/)[0]}`,
      suggestion: '确认 ID 是否正确，可使用 douban search 搜索'
    }), async (input: string, opts) => {
      const episode = opts.episode === undefined ? undefined : parsePositiveInt(opts.episode, '--episode', 1);
      const { id } = await resolveSubject('movie', input, Boolean(opts.json));
      if (episode !== undefined) return showEpisode(id, episode, opts.json);
      const detail = await withSpinner('正在获取电影详情...', () => getMovieDetail(id, { media: opts.media }), !opts.json);
      if (detail.warnings) printWarnings(detail.warnings);
      if (opts.json) console.log(JSON.stringify(detail, null, 2));
      else printMovie(detail);
    }));

  registerSubjectCommands(program, 'movie');
}

async function showEpisode(id: string, number: number, json: boolean) {
  const cookies = await getOptionalSessionCookies();
  const result = await withSpinner('正在获取分集信息...', () => getEpisode(id, number, { cookies }), !json);
  printWarnings(result.warnings);
  if (json) return console.log(JSON.stringify(result, null, 2));
  const { episode, title, episodes_count } = result;
  const original = episode.original_title ?? (!cookies ? '登录后显示（douban login）' : result.partial ? '-' : '暂无');
  console.log(`\n📺 ${title} · 第 ${episode.number} 集${episodes_count ? `（共 ${episodes_count} 集）` : ''}`);
  console.log(`本集中文名: ${episode.title ?? '暂无'}`);
  console.log(`本集原名: ${original}`);
  console.log(`播放时间: ${episode.broadcast_date ?? '暂无'}`);
  console.log(`\n剧情简介:\n${episode.summary ?? '暂无'}`);
  console.log(`\n链接: ${episode.url}`);
}

function printMovie(detail: MovieDetail) {
  const tv = detail.type === 'tv';
  const year = detail.year ? ` (${detail.year})` : '';
  const original = detail.original_title ? ` / ${detail.original_title}` : '';
  console.log(`\n${tv ? '📺' : '🎬'} ${detail.title}${year}${original}${tv ? ' · 剧集' : ''}`);
  console.log(`ID: ${detail.id}`);
  const votes = detail.rating_count === undefined ? '' : `${compactNumber(detail.rating_count)}人评价`;
  const note = [detail.rating_note, votes].filter(Boolean).join('，');
  console.log(`评分: ${detail.rating}${note ? `（${note}）` : ''}`);
  const list = (label: string, values: string[]) => console.log(`${label}: ${values.join(' / ') || '-'}`);
  list('类型', detail.genres);
  list('国家', detail.countries);
  list('时长', detail.durations);
  if (detail.pubdate.length) list(tv ? '首播' : '上映', detail.pubdate);
  const episodes = detail.episodes_info || detail.episodes_count;
  if (episodes) console.log(`集数: ${episodes}`);
  if (detail.vendors.length) {
    const vendors = detail.vendors.map(({ name, payment }) => payment ? `${name}（${payment}）` : name);
    console.log(`播放: ${vendors.join(' / ')}${detail.vendor_note ? ` · ${detail.vendor_note}` : ''}`);
  }
  const trailer = detail.trailers[0];
  if (trailer) console.log(`预告: ${trailer.title}  ${trailer.url}`);
  list('语言', detail.languages);
  console.log(`短评: ${detail.comment_count.toLocaleString()}`);
  console.log(`影评: ${detail.review_count.toLocaleString()}`);
  list('别名', detail.aka);
  list('导演', detail.directors);
  const actors = detail.actors.slice(0, 8).join(' / ');
  console.log(`演员: ${actors || '-'}${detail.actors.length > 8 ? ` 等 ${detail.actors.length} 人` : ''}`);
  console.log(`\n简介:\n${detail.summary || '-'}`);
  if (detail.recommendations.length) list('\n相似推荐', detail.recommendations.map(item => `${item.title}(${item.rating})`));
  console.log(`\n链接: ${detail.url}`);
}
