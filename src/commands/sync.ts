import { lstatSync, statSync } from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import type { CollectionKind } from '../api/collection.js';
import { syncCollection, type SyncedItem, type SyncProgress } from '../api/collection-sync.js';
import { isRecord } from '../api/common.js';
import { ensureAuth } from '../auth/index.js';
import { readLibrary } from '../storage/library.js';
import { publishCheckpoint, secureAtomicWriteFile } from '../storage/secure-file.js';
import { withSpinner } from '../ui/spinner.js';
import { CliArgumentError, createErrorPayload, printWarnings, withErrorHandler } from '../utils/error.js';
import { parseDelaySeconds } from '../utils/timing.js';

function revision(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return stat && `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
}

function load(file: string, kind: CollectionKind, userId: string): SyncProgress {
  const data = readLibrary(file);
  const { sync, items } = data;
  if (data.userId && data.userId !== userId) throw new CliArgumentError(`文件不属于当前账号 ${userId}，请检查 douban whoami 或换一个新文件名`);
  if (data.kind !== kind || data.userId !== userId || data.brief || (data.partial && !file.endsWith('.pending.json'))
    || !isRecord(sync) || sync.version !== 1
    || !isRecord(sync.totals) || new Set(items.map(item => item.id)).size !== items.length) {
    throw new CliArgumentError(`不能把 ${file} 当作同步文件覆盖，请换一个新文件名。普通备份可用 douban library 查看`);
  }
  const totals: SyncProgress['totals'] = {};
  for (const status of ['collect', 'wish', 'do'] as const) {
    const total = sync.totals[status];
    const count = items.filter(item => item.status === status).length;
    if (data.partial && !count && total === undefined) continue;
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < count || (!data.partial && count !== total)) {
      throw new CliArgumentError(`同步文件条数异常：${file}，请换一个新文件名`);
    }
    totals[status] = total;
  }
  return { items, totals, reused: 0 };
}

function changes(before: SyncedItem[], after: SyncedItem[]) {
  const old = new Map(before.map(item => [item.id, item]));
  let added = 0, updated = 0;
  for (const item of after) {
    const prior = old.get(item.id);
    if (!prior) added++;
    else if (prior.status !== item.status || prior.rating !== item.rating || prior.date !== item.date || prior.comment !== item.comment) updated++;
    old.delete(item.id);
  }
  return { added, updated, removed: old.size };
}

function register(parent: Command, kind: CollectionKind) {
  const movie = kind === 'movie';
  const command = movie ? 'sync' : 'book sync';
  const example = `douban ${command} -o my-${movie ? 'movies' : 'books'}.json`;
  parent.command('sync')
    .helpGroup(movie ? '账号:' : '图书:')
    .description(`同步当前登录账号的${movie ? '片单' : '书单'}到本机（含私密记录，不修改豆瓣）`)
    .requiredOption('-o, --output <path>', '新的 .json 文件或上次 sync 的路径；中断后用同一路径继续')
    .option('--full', '从头核对所有记录，包括旧评分和短评，不复用进度')
    .option('--delay <seconds>', '分页请求间隔（秒）', '3')
    .option('--json', '输出保存路径、数量和变化摘要，不输出短评')
    .addHelpText('after', `\n${example}\n首次完整读取，以后优先核对最近记录。离线查看：douban library <文件>`)
    .action(withErrorHandler({ command, suggestion: `运行 douban ${command} --help 查看用法` }, async opts => {
      const file = path.resolve(opts.output);
      if (!/\.json$/i.test(file) || /\.pending\.json$/i.test(file)) throw new CliArgumentError('请指定 .json 文件，.pending.json 留给同步进度');
      if (!statSync(path.dirname(file), { throwIfNoEntry: false })?.isDirectory()) throw new CliArgumentError(`请先创建目录：${path.dirname(file)}`);
      const checkpoint = file.replace(/\.json$/i, '.pending.json');
      const delayMs = Math.round(parseDelaySeconds(opts.delay) * 1000);
      const { accountId: userId, cookies } = await ensureAuth();
      const original = revision(file);
      let pendingRevision = revision(checkpoint);
      const previous = original ? load(file, kind, userId) : undefined;
      const pending = pendingRevision ? load(checkpoint, kind, userId) : undefined;
      const progress: SyncProgress = { items: [], totals: {}, reused: 0 };
      const save = (partial: boolean) => {
        if (revision(file) !== original || revision(checkpoint) !== pendingRevision) {
          throw new Error('同步期间文件已被其他程序修改，本次不会覆盖');
        }
        const { items, totals, reused } = progress;
        const metadata = {
          kind, userId, exported_at: new Date().toISOString(), count: items.length, partial,
          warnings: partial ? ['同步尚未完成'] : [], sync: { version: 1, totals, reused }
        };
        secureAtomicWriteFile(checkpoint, JSON.stringify({ metadata, items }) + '\n');
        pendingRevision = revision(checkpoint);
      };
      const warnings: string[] = [];
      const canSave = () => progress.items.length > 0 && (opts.full || !pending || progress.items.length >= pending.items.length);
      try {
        await withSpinner(() => `正在同步 ${userId} · 已读取 ${progress.items.length} 条`, () => syncCollection({
          kind, userId, cookies, delayMs, progress,
          previous: opts.full ? undefined : previous?.items,
          pending: opts.full ? undefined : pending,
          checkpoint: () => { if (canSave()) save(true); }
        }), !opts.json);
      } catch (error) {
        if (!canSave()) throw error;
        const detail = createErrorPayload(error, { command }).error;
        warnings.push(detail.code === 'RATE_LIMITED' ? '豆瓣暂时限制了请求，请稍后再试'
          : [detail.message, detail.suggestion].filter(Boolean).join('；'));
        save(true);
        printWarnings(warnings);
        process.exitCode = 2;
      }
      const { items, reused } = progress;
      const partial = warnings.length > 0;
      if (!partial) {
        save(false);
        publishCheckpoint(checkpoint, file);
      }
      const diff = partial ? undefined : changes(previous?.items ?? [], items);
      const result = { kind, userId, path: partial ? checkpoint : file, count: items.length, reused, changes: diff, partial, warnings };
      if (opts.json) console.log(JSON.stringify(result));
      else if (diff) {
        console.log(`已同步 ${userId} 的 ${items.length} 条记录到 ${file}（新增 ${diff.added}，修改 ${diff.updated}，移除 ${diff.removed}）`);
        if (reused) console.log(`其中 ${reused} 条沿用已有记录，核对历史修改请用 --full。`);
      } else console.log(`同步中断，已保存 ${items.length} 条到 ${checkpoint}，未覆盖目标文件。稍后运行原命令继续，不加 --full。`);
    }));
}

export function registerSyncCommands(program: Command, book: Command): void {
  register(program, 'movie');
  register(book, 'book');
}
