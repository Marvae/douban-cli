import type { Command } from 'commander';
import { getBookNotes } from '../api/book.js';
import { getSubjectComments, getSubjectReviews, type SubjectKind, type SubjectPaginatedResult } from '../api/subject.js';
import { printListHeading, printPosts, subjectLabel } from '../ui/output.js';
import { withPagination } from '../ui/pagination.js';
import { withSpinner } from '../ui/spinner.js';
import { printWarnings, withErrorHandler } from '../utils/error.js';
import { getPageRange, pageToOffset, parsePositiveInt } from '../utils/parsing.js';
import { resolveSubject } from './resolve.js';

/** Short comments, reviews and notes all return one page of { items, total }. */
export function registerPosts(parent: Command, kind: SubjectKind): void {
  const movie = kind === 'movie';
  function add<T>(name: string, label: string, icon: string,
    read: (id: string, start: number, limit: number) => Promise<SubjectPaginatedResult<T>>,
    render: (items: T[], offset: number) => void): void {
    const command = movie ? name : `book ${name}`;
    parent.command(`${name} <${movie ? 'id-or-title' : 'query'}>`)
      .helpGroup(movie ? '电影:' : '图书:')
      .description(`${label}（${movie ? 'ID 或片名' : 'ID、ISBN 或书名'}）`)
      .option('-p, --page <n>', '页码（从 1 开始）', '1')
      .option('-n, --limit <n>', '每页数量', '20')
      .option('--json', '以 JSON 输出')
      .action(withErrorHandler(([query]) => ({
        command, target: `${movie ? 'ID' : '书籍'}: ${query}`, suggestion: `可尝试：douban ${command} ${movie ? '1292052' : '三体'}`
      }), async (query, opts) => {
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
