import { Option, type Command } from 'commander';
import { getBookNotes } from '../api/book.js';
import type { SearchReadOptions } from '../api/search.js';
import { getOptionalSessionCookies } from '../auth/index.js';
import {
  getSubjectComments, getSubjectRatingStats, getSubjectReviews,
  type SubjectKind, type SubjectPaginatedResult, type SubjectRatingStats
} from '../api/subject.js';
import { compactNumber, printListHeading, printPosts, printRatingBars, subjectLabel } from '../ui/output.js';
import { truncateDisplay } from '../ui/text.js';
import { withPagination } from '../ui/pagination.js';
import { withSpinner } from '../ui/spinner.js';
import { CliArgumentError, printWarnings, withErrorHandler } from '../utils/error.js';
import { getPageRange, pageToOffset, parseNonNegativeInt, parsePositiveInt, parsePositiveIntAtMost } from '../utils/parsing.js';
import { resolveSubject } from './resolve.js';

export function registerSearch<T>(
  command: Command, kind: SubjectKind,
  read: (query: string, start: number, limit: number, options: SearchReadOptions) => Promise<T[]>,
  render: (items: T[], heading: string, start: number) => void
): void {
  const movie = kind === 'movie';
  command.addOption(new Option('--meta', 'JSON 附查询范围和完整性').implies({ json: true }))
    .option('-s, --start <n>', '起始偏移', '0')
    .option('-n, --limit <n>', '返回数量', '20')
    .option('--json', '以 JSON 输出')
    .action(withErrorHandler(([keyword]) => ({
      command: movie ? 'search' : 'book search', target: `关键词: ${keyword}`,
      suggestion: movie ? '可尝试：douban search 沙丘' : '可尝试：douban book search 三体 -n 20'
    }), async (keyword: string, opts) => {
      if (!keyword.trim()) throw new CliArgumentError('搜索关键词不能为空');
      const start = parseNonNegativeInt(opts.start, '--start', 0);
      const limit = parsePositiveInt(opts.limit, '--limit', 20);
      const warnings: string[] = [];
      const cookies = await getOptionalSessionCookies();
      const page = {};
      const items = await withSpinner(`正在搜索“${keyword}”...`,
        () => read(keyword, start, limit, { cookies, warnings, page }), !opts.json);
      printWarnings(warnings);
      if (opts.json) {
        const result = opts.meta ? { items, start, limit, ...page, partial: warnings.length > 0, warnings } : items;
        console.log(JSON.stringify(result, null, 2));
      } else render(items, movie ? `🔍 搜索: ${keyword}` : `🔍 搜索书籍 · ${keyword}`, start);
    }));
}

export function registerTop250<T>(
  command: Command, kind: SubjectKind,
  read: (start: number, limit: number, warnings: string[]) => Promise<T[]>,
  render: (items: T[], heading: string, offset: number) => void
): void {
  const movie = kind === 'movie';
  const prefix = movie ? '' : 'book ';
  const label = movie ? '豆瓣电影 Top250' : '豆瓣图书 Top250';
  command.description(label)
    .option('-p, --page <n>', '页码（从 1 开始）', '1')
    .option('-n, --limit <n>', '每页数量', '25')
    .option('--json', '以 JSON 数组输出')
    .addOption(new Option('--meta', 'JSON 附页码、完整性和警告，中断时退出码 2').implies({ json: true }))
    .action(withErrorHandler({ command: prefix + command.name(), suggestion: `可尝试：douban ${prefix}top250 -n 10 --page 2` }, async opts => {
      const total = 250;
      const limit = parsePositiveIntAtMost(opts.limit, '--limit', 25, total);
      const page = parsePositiveIntAtMost(opts.page, '--page', 1, Math.ceil(total / limit));
      const load = async (current: number) => {
        const start = pageToOffset(current, limit);
        const warnings: string[] = [];
        const items = await withSpinner(`正在获取${label}...`, () => read(start, limit, warnings), !opts.json);
        if (!warnings.length && items.length < Math.min(limit, total - start)) warnings.push('本页榜单条目不足');
        printWarnings(warnings);
        const partial = warnings.length > 0;
        if (partial) process.exitCode = 2;
        return { items, page: current, limit, total, partial, warnings, hasMore: start + items.length < total };
      };
      if (opts.json) {
        const result = await load(page);
        console.log(JSON.stringify(opts.meta ? result : result.items, null, 2));
        return;
      }
      await withPagination({
        startPage: page, pageSize: limit,
        fetchPage: async current => {
          const result = await load(current);
          return { ...result, interrupted: result.partial };
        },
        renderPage: (items, current) => {
          const { from, to } = getPageRange(current, limit, items.length);
          render(items, `${movie ? '🎬' : '📚'} ${label} · 第 ${from}-${to} ${movie ? '部' : '本'}`, pageToOffset(current, limit));
        }
      });
    }));
}

function showRating(kind: SubjectKind, stats: SubjectRatingStats): void {
  const score = stats.missing === 'rating' ? '' : ` (${stats.value}分，${compactNumber(stats.count)}人评价)`;
  console.log(`\n⭐ 评分分布${score}\n`);
  if (stats.missing === 'distribution') return;
  printRatingBars(stats.stars);
  if (kind === 'book') {
    console.log(`\n想读: ${compactNumber(stats.wish_count)}`);
    console.log(`在读: ${compactNumber(stats.doing_count)}`);
    console.log(`读过: ${compactNumber(stats.done_count)}`);
    return;
  }
  console.log('\n📊 统计');
  console.log(`想看: ${stats.wish_count.toLocaleString()}`);
  console.log(`看过: ${stats.done_count.toLocaleString()}`);
  if (stats.type_ranks.length) console.log('\n🏆 类型排名');
  for (const { type, rank } of stats.type_ranks) console.log(`${type}: 超过 ${Math.round(rank * 100)}% 同类作品`);
}

export function registerSubjectCommands(parent: Command, kind: SubjectKind): void {
  const movie = kind === 'movie';
  const subjectCommand = (name: string, label: string) => parent.command(`${name} <${movie ? 'id-or-title' : 'query'}>`)
    .helpGroup(movie ? '电影:' : '图书:')
    .description(`${label}（ID、豆瓣链接、${movie ? '片名' : 'ISBN 或书名'}）`);
  const context = (name: string) => ([query]: unknown[]) => {
    const command = movie ? name : `book ${name}`;
    return { command, target: `${movie ? '电影' : '书籍'}: ${String(query).split(/[?#]/)[0]}`, suggestion: `可尝试：douban ${command} ${movie ? '1292052' : '三体'}` };
  };

  subjectCommand('rating', '评分分布')
    .option('--json', '以 JSON 输出')
    .action(withErrorHandler(context('rating'), async (query: string, opts: { json?: boolean }) => {
      const { id } = await resolveSubject(kind, query, Boolean(opts.json));
      const stats = await withSpinner('正在获取评分分布...', () => getSubjectRatingStats(kind, id), !opts.json);
      if (stats.warnings) printWarnings(stats.warnings);
      if (opts.json) console.log(JSON.stringify(stats, null, 2));
      else showRating(kind, stats);
    }));

  // Comments, reviews and notes share the same pagination contract.
  function add<T>(name: string, label: string, icon: string,
    read: (id: string, start: number, limit: number) => Promise<SubjectPaginatedResult<T>>,
    render: (items: T[], offset: number) => void): void {
    subjectCommand(name, label)
      .option('-p, --page <n>', '页码（从 1 开始）', '1')
      .option('-n, --limit <n>', '每页数量', '20')
      .option('--json', '以 JSON 输出')
      .action(withErrorHandler(context(name), async (query: string, opts: { page: string; limit: string; json?: boolean }) => {
        const limit = parsePositiveInt(opts.limit, '--limit', 20);
        const page = parsePositiveInt(opts.page, '--page', 1);
        const { id, title } = await resolveSubject(kind, query, Boolean(opts.json));
        const load = async (start: number) => {
          const result = await withSpinner(`正在获取${label}...`, () => read(id, start, limit), !opts.json);
          if (result.warnings) printWarnings(result.warnings);
          return result;
        };
        if (opts.json) {
          console.log(JSON.stringify(await load(pageToOffset(page, limit)), null, 2));
          return;
        }
        await withPagination<T>({
          startPage: page, pageSize: limit,
          fetchPage: async current => {
            const start = pageToOffset(current, limit);
            const result = await load(start);
            return { ...result, hasMore: start + (result.partial ? limit : result.items.length) < result.total };
          },
          renderPage: (items, current, total) => {
            const { from, to } = getPageRange(current, limit, items.length);
            printListHeading(`${icon} ${label} · ${subjectLabel(id, title)}`, total, from, to);
            render(items, pageToOffset(current, limit));
          }
        });
      }));
  }
  add('comments', '热门短评', '💬', (id, start, n) => getSubjectComments(kind, id, 'hot', start, n), printPosts);
  add('reviews', movie ? '热门影评摘要和原文链接' : '热门书评摘要和原文链接', '📝',
    (id, start, n) => getSubjectReviews(kind, id, start, n), (items, start) => printPosts(items, start, true));
  if (!movie) add('notes', '读书笔记摘要和原文链接', '📒', getBookNotes, (items, start) => {
    if (!items.length) console.log('暂无内容');
    items.forEach((item, index) => {
      const page = item.page ? `第${item.page}页` : '';
      const chapter = item.chapter === '-' ? '' : item.chapter;
      const heading = [item.user, page && !chapter.includes(page) && page, chapter, item.time].filter(Boolean).join(' · ');
      console.log(`${String(start + index + 1).padStart(2)}. ${heading}`);
      if (item.content) console.log(`    ${truncateDisplay(item.content, 320).replaceAll('\n', '\n    ')}`);
      console.log(`    原文：${item.url}\n`);
    });
  });
}
