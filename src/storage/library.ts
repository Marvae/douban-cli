import { lstatSync, readFileSync } from 'node:fs';
import type { CollectionKind } from '../api/collection.js';
import type { SyncedItem } from '../api/collection-sync.js';
import { isRecord } from '../api/common.js';
import { CliArgumentError } from '../utils/error.js';

/** Check the actual destination, including the alternate path used for partial results. */
export function checkExportTarget(file: string, kind: CollectionKind, userId: string): void {
  if (!/\.json$/i.test(file) || !lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const text = readFileSync(file, 'utf8');
  let data: unknown;
  try { data = JSON.parse(text); } catch { return; }
  if (!isRecord(data) || !isRecord(data.metadata) || !Array.isArray(data.items)) return;
  const meta = data.metadata;
  if (meta.sync || (meta.kind && meta.kind !== kind) || (meta.userId && meta.userId !== userId)) {
    throw new CliArgumentError(`不能覆盖同步档案或其他账号、类型的备份：${file}，请换一个文件名`);
  }
}

/** Only accept the CLI's JSON exports. A malformed row must not silently shrink a collection. */
export function readLibrary(file: string) {
  const invalid = () => new CliArgumentError(`无法读取豆瓣收藏，请使用 export 导出的 JSON 文件：${file}`);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) throw new CliArgumentError(`找不到文件：${file}，请检查路径或先用 export 导出 JSON`);
  if (!stat.isFile()) throw invalid();
  const text = readFileSync(file, 'utf8');
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw invalid(); }
  if (!isRecord(data) || !isRecord(data.metadata) || !Array.isArray(data.items)) throw invalid();
  const { kind, count, partial, exported_at, userId, sync, statuses } = data.metadata;
  const brief = data.metadata.brief === true;
  if ((kind !== 'movie' && kind !== 'book') || count !== data.items.length || typeof partial !== 'boolean'
    || typeof exported_at !== 'string' || !Number.isFinite(Date.parse(exported_at))) throw invalid();
  const items = data.items.map((item: unknown): SyncedItem => {
    if (!isRecord(item)) throw invalid();
    const { id, title, status, rating, date, comment, cover, url } = item;
    if (typeof id !== 'string' || !/^\d+$/.test(id) || typeof title !== 'string' || !title.trim()
      || (status !== 'collect' && status !== 'wish' && status !== 'do')
      || typeof rating !== 'number' || !Number.isInteger(rating) || rating < 0 || rating > 5) throw invalid();
    if (brief) return { kind, id, title, status, rating, date: '', comment: '', cover: '', url: '' };
    if (item.kind !== kind || typeof comment !== 'string' || typeof cover !== 'string' || typeof url !== 'string'
      || typeof date !== 'string' || (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))) throw invalid();
    return { kind, id, title, status, rating, date, comment, cover, url };
  });
  return { kind: kind as CollectionKind, userId, brief, partial, exported_at, sync, items, statuses };
}
