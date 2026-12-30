import { stripVTControlCharacters } from 'node:util';
import { Command } from 'commander';
import { isRecord } from '../api/common.js';
import { readLibrary } from '../storage/library.js';
import { formatStars, STATUS_LABELS } from '../ui/output.js';
import { withPagination } from '../ui/pagination.js';
import { CliArgumentError, printWarnings, withErrorHandler } from '../utils/error.js';
import { pageToOffset, parsePositiveInt, parsePositiveIntAtMost } from '../utils/parsing.js';
import { pickStatuses } from './collection.js';

export function registerLibraryCommand(program: Command): void {
  program.command('library <file> [keyword]')
    .helpGroup('用户与豆列:')
    .description('离线查 JSON 片单或书单，按标题、标记年份和个人评分筛选')
    .option('--watched', '只看已看电影和剧集')
    .option('--read', '只看已读图书')
    .option('--wish', '只看想看或想读')
    .option('--doing', '只看在看')
    .option('--reading', '只看在读')
    .option('-y, --year <year>', '标记年份，不是出版或上映年份')
    .option('--min-rating <n>', '我的最低评分（1–5 星）')
    .option('--comments', '同时搜索并显示个人短评')
    .option('-p, --page <n>', '页码', '1')
    .option('-n, --limit <n>', '每页条数', '15')
    .option('--json', '输出筛选结果和来源时间，不含账号')
    .action(withErrorHandler({ command: 'library', suggestion: '例如：douban library movies.json --wish' }, async (file, keyword, opts) => {
      const page = parsePositiveInt(opts.page, '--page', 1);
      const limit = parsePositiveIntAtMost(opts.limit, '--limit', 15, 3000);
      const min = opts.minRating === undefined ? 0 : parsePositiveIntAtMost(opts.minRating, '--min-rating', 1, 5);
      if (opts.year !== undefined && !/^\d{4}$/.test(opts.year)) throw new CliArgumentError('--year 需要四位年份');
      const { kind, brief, items, partial, exported_at, sync, statuses: included } = readLibrary(file);
      if (kind === 'book' ? opts.watched || opts.doing : opts.read || opts.reading) {
        throw new CliArgumentError(kind === 'book' ? '书单请用 --read 或 --reading' : '片单请用 --watched 或 --doing');
      }
      if (brief && (opts.year || opts.comments)) throw new CliArgumentError('精简版没有标记日期和短评，请使用完整 JSON');
      const statuses = pickStatuses(kind, opts);
      if (statuses.length === 1 && Array.isArray(included) && !included.includes(statuses[0])) {
        throw new CliArgumentError(`这份文件没有导出“${STATUS_LABELS[kind][statuses[0]]}”，请换用包含该状态的备份`);
      }
      const query = keyword?.trim().toLowerCase();
      const rows = items.filter(row => statuses.includes(row.status) && row.rating >= min
        && (!opts.year || row.date.startsWith(opts.year))
        && (!query || row.title.toLowerCase().includes(query) || (opts.comments && row.comment.toLowerCase().includes(query))));
      const warnings = partial ? ['来源文件不完整，只在已保存的记录中筛选'] : [];
      printWarnings(warnings);
      if (partial) process.exitCode = 2;
      const reused = isRecord(sync) && typeof sync.reused === 'number' ? sync.reused : 0;
      const fetchPage = (current: number) => {
        const start = pageToOffset(current, limit);
        return { items: rows.slice(start, start + limit), total: rows.length, hasMore: start + limit < rows.length };
      };
      if (opts.json) {
        const result = fetchPage(page);
        const entries = result.items.map(({ id, title, status, rating, date, comment }) => ({
          id, title, status, rating, ...(!brief && { date }), ...(opts.comments && { comment })
        }));
        console.log(JSON.stringify({ kind, exported_at, reused, partial, warnings, page, limit, ...result, items: entries }));
        return;
      }
      await withPagination({
        startPage: page, pageSize: limit, fetchPage: async current => fetchPage(current),
        renderPage: (entries, current) => {
          console.log(`\n本地${kind === 'book' ? '书单' : '片单'} · ${exported_at.slice(0, 10)} · 匹配 ${rows.length} 条（第 ${current} 页）`);
          if (reused) console.log(`来源中有 ${reused} 条沿用旧记录`);
          for (const row of entries) {
            console.log(`${STATUS_LABELS[kind][row.status]}  ${stripVTControlCharacters(row.title)}  ${formatStars(row.rating)}  ${row.date}  ID ${row.id}`);
            if (opts.comments && row.comment) console.log(`  “${stripVTControlCharacters(row.comment)}”`);
          }
        }
      });
    }));
}
