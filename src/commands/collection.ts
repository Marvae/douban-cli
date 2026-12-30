import { Command, Option } from 'commander';
import { getUserCollectionPageWithSession, type CollectionStatus } from '../api/collection.js';
import type { SubjectKind } from '../api/subject.js';
import { ensureAuth, getOptionalSessionCookies } from '../auth/index.js';
import { readConfig } from '../storage/config.js';
import { printCollectionItems, STATUS_LABELS } from '../ui/output.js';
import { withPagination } from '../ui/pagination.js';
import { withSpinner } from '../ui/spinner.js';
import { CliArgumentError, printWarnings, withErrorHandler } from '../utils/error.js';
import { pageToOffset, parsePositiveInt } from '../utils/parsing.js';

const PAGE_SIZE = 15;
export interface StatusOptions {
  wish?: boolean;
  doing?: boolean;
  reading?: boolean;
  watched?: boolean;
  read?: boolean;
}

interface Options extends StatusOptions {
  page?: string;
  limit?: string;
  json?: boolean;
  meta?: boolean;
}

/** Keep the verified identity and its session together throughout a read. */
export async function resolveCollectionTarget(explicitUser: string | undefined, showSpinner: boolean) {
  const userId = (explicitUser ?? readConfig().user)?.trim();
  if (userId) return { userId, cookies: await getOptionalSessionCookies(), configured: explicitUser === undefined };
  if (explicitUser !== undefined) throw new CliArgumentError('用户 ID 不能为空');
  try {
    const auth = await withSpinner('正在识别当前登录用户...', () => ensureAuth(), showSpinner);
    return { userId: auth.accountId, cookies: auth.cookies, configured: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}；也可以用 douban config --user <id> 指定默认用户`, { cause: error });
  }
}

/** Exports request all statuses by default; lists show the first one. */
export function pickStatuses(kind: SubjectKind, opts: StatusOptions): CollectionStatus[] {
  const inProgress = kind === 'movie' ? opts.doing : opts.reading;
  const finished = kind === 'movie' ? opts.watched : opts.read;
  if ([finished, opts.wish, inProgress].filter(Boolean).length > 1) {
    throw new CliArgumentError('不能同时使用多个收藏状态');
  }
  if (finished) return ['collect'];
  if (opts.wish) return ['wish'];
  if (inProgress) return ['do'];
  return ['collect', 'wish', 'do'];
}

async function showCollection(kind: SubjectKind, opts: Options, explicitUser?: string): Promise<void> {
  const [status] = pickStatuses(kind, opts);
  const page = parsePositiveInt(opts.page, '--page', 1);
  const limit = parsePositiveInt(opts.limit, '--limit', PAGE_SIZE);
  const { userId, cookies, configured } = await resolveCollectionTarget(explicitUser, !opts.json);
  const owner = configured ? `默认用户 ${userId} ` : explicitUser ? `用户 ${userId} ` : '我';
  const noun = kind === 'movie' ? '片单' : '书单';
  const label = STATUS_LABELS[kind][status];
  const load = async (current: number) => {
    const start = pageToOffset(current, limit);
    const result = await withSpinner(`正在获取${owner}的${label}${noun}...`,
      () => getUserCollectionPageWithSession({ kind, userId, status, start, count: limit }, cookies), !opts.json);
    printWarnings(result.warnings);
    return result;
  };
  if (opts.json) {
    const result = await load(page);
    console.log(JSON.stringify(opts.meta ? { kind, user: { id: userId }, status, page, limit, ...result } : result.items, null, 2));
    return;
  }
  await withPagination({
    startPage: page, pageSize: limit,
    fetchPage: async current => {
      const result = await load(current);
      return { ...result, hasMore: result.nextStart !== null };
    },
    renderPage: (items, current) => {
      console.log(`\n${explicitUser || configured ? '👤' : '🙋'} ${owner}的${noun} · ${label}（第 ${current} 页）\n`);
      printCollectionItems(items, pageToOffset(current, limit));
    }
  });
}

export function registerCollectionCommands(program: Command, book: Command): void {
  for (const kind of ['movie', 'book'] as const) {
    const movie = kind === 'movie';
    const labels = STATUS_LABELS[kind];
    const prefix = movie ? '' : 'book ';
    const list = (name: string, owner: string) => (movie ? program : book).command(name)
      .helpGroup(movie ? '用户与豆列:' : '图书:')
      .description(`${owner}的${movie ? '电影片单' : '书单'}（默认${labels.collect}）`)
      .option('--wish', `查看“${labels.wish}”列表`)
      .option(movie ? '--doing' : '--reading', `查看“${labels.do}”列表`)
      .option('-p, --page <n>', '页码（从 1 开始）', '1')
      .option('-n, --limit <n>', '每页数量', String(PAGE_SIZE))
      .option('--json', '以 JSON 输出')
      .addOption(new Option('--meta', 'JSON 附实际用户、总数、下一页偏移及完整性').implies({ json: true }));
    list('user <userId>', '指定用户').action(withErrorHandler(([id]) => ({
      command: `${prefix}user`, target: `用户ID: ${id}`, suggestion: `可尝试：douban ${prefix}user <userId> --wish`
    }), (id, opts) => showCollection(kind, opts, id)));
    list('me', '默认用户或登录账号').action(withErrorHandler({
      command: `${prefix}me`, suggestion: '可先运行 douban login 或 douban config --user <id>'
    }, opts => showCollection(kind, opts)));
  }
}
