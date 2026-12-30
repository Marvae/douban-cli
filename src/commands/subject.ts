import type { Command } from 'commander';
import { getBookNotes } from '../api/book.js';
import {
  getSubjectComments, getSubjectRatingStats, getSubjectReviews,
  type SubjectKind, type SubjectPaginatedResult, type SubjectRatingStats
} from '../api/subject.js';
import { compactNumber, printListHeading, printPosts, printRatingBars, subjectLabel } from '../ui/output.js';
import { withPagination } from '../ui/pagination.js';
import { withSpinner } from '../ui/spinner.js';
import { printWarnings, withErrorHandler } from '../utils/error.js';
import { getPageRange, pageToOffset, parsePositiveInt } from '../utils/parsing.js';
import { resolveSubject } from './resolve.js';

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
  add('reviews', movie ? '热门影评' : '热门书评', '📝', (id, start, n) => getSubjectReviews(kind, id, start, n), printPosts);
  if (!movie) add('notes', '读书笔记', '📒', getBookNotes, (items, start) => {
    if (!items.length) console.log('暂无内容');
    items.forEach((item, index) => {
      console.log(`${String(start + index + 1).padStart(2)}. ${item.user} · ${item.chapter}`);
      console.log(`    ${item.content}`);
      console.log(`    ${item.time}\n`);
    });
  });
}
