import {
  getUserCollectionPageWithSession, type CollectionKind, type CollectionStatus, type UserCollectionItem
} from './collection.js';
import { sleep } from '../utils/timing.js';

export type SyncedItem = UserCollectionItem & { status: CollectionStatus };
export interface SyncProgress {
  items: SyncedItem[];
  totals: Partial<Record<CollectionStatus, number>>;
  reused: number;
}

const PAGE = 15;
const statuses = ['collect', 'wish', 'do'] as const;

/** Only reuse a suffix when the count change is explained by new IDs at the
 * front and at least five consecutive old IDs still line up. Edits further
 * back need a full scan; report the exact number of rows not read this run. */
function alignedTail(old: SyncedItem[], head: SyncedItem[], total: number) {
  const added = total - old.length;
  if (added < 0 || added > head.length - 5) return;
  const previous = new Set(old.map(item => item.id));
  if (!head.every(({ id }, i) => i < added ? !previous.has(id) : id === old[i - added]?.id)) return;
  return old.slice(head.length - added);
}

export async function syncCollection(options: {
  kind: CollectionKind;
  userId: string;
  cookies: string;
  delayMs: number;
  previous?: SyncedItem[];
  pending?: SyncProgress;
  progress: SyncProgress;
  checkpoint: () => void;
}) {
  const { kind, userId, cookies, delayMs, previous, pending, progress } = options;
  const seen = new Set<string>();
  const tails = new Map<CollectionStatus, SyncedItem[]>();
  let requests = 0;
  let savedAt = 0;

  async function pageAt(status: CollectionStatus, start: number) {
    if (requests >= 200) throw new Error('本次已读 200 页，请稍后再次运行以继续');
    if (requests++ && delayMs) await sleep(delayMs);
    const page = await getUserCollectionPageWithSession({ kind, userId, status, start, count: PAGE }, cookies);
    if (page.partial || page.interrupted) throw new Error(page.warnings.join('；') || '收藏页面不完整');
    const end = start + page.items.length;
    const total = page.total ?? progress.totals[status];
    if (total === undefined || !Number.isSafeInteger(total)) throw new Error('页面未提供有效收藏总数，无法核实记录是否完整');
    if (progress.totals[status] !== undefined && progress.totals[status] !== total) throw new Error('同步时收藏数量发生变化');
    if (page.nextStart !== null && (page.nextStart !== end || end === start)) throw new Error('收藏分页不连续');
    if (page.nextStart === null ? total !== end : end >= total) throw new Error('实际读取条数与收藏总数不符');
    progress.totals[status] = total;
    return { next: page.nextStart, rows: page.items.map(item => ({ ...item, status })) };
  }

  function append(rows: SyncedItem[]) {
    for (const row of rows) {
      if (seen.has(row.id)) throw new Error('收藏中出现重复作品，可能正在变更状态');
      seen.add(row.id);
    }
    progress.items.push(...rows);
  }

  async function finish(status: CollectionStatus, next: number | null, old?: SyncedItem[]) {
    const total = progress.totals[status];
    const start = progress.items.length - (next ?? 0);
    while (next !== null) {
      if (old && total !== undefined && total - old.length <= next - 5) {
        const tail = alignedTail(old, progress.items.slice(start), total);
        if (tail) {
          tails.set(status, tail);
          return;
        }
        old = undefined;
      }
      if (!savedAt || requests - savedAt >= 10) {
        options.checkpoint();
        savedAt = requests;
      }
      const page = await pageAt(status, next);
      append(page.rows);
      next = page.next;
    }
  }

  for (const status of statuses) {
    const head = await pageAt(status, 0);
    append(head.rows);
    if (head.next === null) continue;
    const total = progress.totals[status];
    const saved = pending?.items.filter(row => row.status === status);
    // Recheck both ends of a checkpoint before trusting its offsets.
    if (saved && saved.length > 2 * PAGE && total !== undefined && total === pending?.totals[status]
      && head.rows.every((row, i) => row.id === saved[i].id)) {
      const offset = Math.floor((saved.length - 1) / PAGE) * PAGE;
      const last = await pageAt(status, offset);
      if (last.rows.length + offset === saved.length && last.rows.every((row, i) => row.id === saved[offset + i].id)) {
        const middle = saved.slice(head.next, offset);
        append(middle);
        progress.reused += middle.length;
        append(last.rows);
        await finish(status, last.next);
        continue;
      }
    }
    const old = pending ? undefined : previous?.filter(row => row.status === status);
    await finish(status, head.next, old);
  }

  // An ID may have moved from deep in a cached status to the head of another.
  // Read the affected suffix rather than publishing two copies or dropping one.
  for (const [status, tail] of tails) {
    if (tail.some(item => seen.has(item.id))) await finish(status, progress.totals[status]! - tail.length);
    else {
      append(tail);
      progress.reused += tail.length;
    }
  }
}
