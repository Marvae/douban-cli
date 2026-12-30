import { beforeEach, expect, it, vi } from 'vitest';
import { syncCollection, type SyncedItem, type SyncProgress } from '../api/collection-sync.ts';
import type { CollectionStatus, UserCollectionPageOptions } from '../api/collection.ts';

const page = vi.hoisted(() => vi.fn());
vi.mock('../api/collection.js', () => ({ getUserCollectionPageWithSession: page }));

function records(count: number, status: CollectionStatus = 'collect'): SyncedItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: String(count - i), title: 'Example', status, rating: 4, date: '', comment: '', cover: '', url: '', kind: 'movie'
  }));
}

const empty = (): SyncProgress => ({ items: [], totals: {}, reused: 0 });
let rows: SyncedItem[];
function run(previous?: SyncedItem[], pending?: SyncProgress, progress = empty()) {
  return syncCollection({ kind: 'movie', userId: 'sample', cookies: 'fixture', delayMs: 0,
    previous, pending, progress, checkpoint: vi.fn() }).then(() => progress);
}
const starts = () => page.mock.calls.filter(([options]) => options.status === 'collect').map(([options]) => options.start);

beforeEach(() => {
  rows = records(75);
  page.mockReset().mockImplementation(async ({ status, start = 0, count = 15 }: UserCollectionPageOptions) => {
    const all = rows.filter(row => row.status === status);
    const items = all.slice(start, start + count);
    return { items, total: all.length, nextStart: start + count < all.length ? start + count : null, partial: false, warnings: [] };
  });
});

it('reads past a burst of new entries, refreshes the overlap and reports the unverified suffix', async () => {
  rows[24].comment = 'changed';
  rows[70].rating = 1;
  const progress = await run(records(55));
  expect(starts()).toEqual([0, 15]);
  expect(progress.reused).toBe(45);
  expect(progress.items).toHaveLength(75);
  expect(progress.items[24].comment).toBe('changed');
  expect(progress.items[70].rating).toBe(4);
  const full = await run();
  expect(full.reused).toBe(0);
  expect(full.items[70].rating).toBe(1);
});

it('scans to the end on deletion even when the first page is identical', async () => {
  rows.splice(50, 1);
  expect((await run(records(75))).items).toEqual(rows);
  expect(starts()).toEqual([0, 15, 30, 45, 60]);
});

it('reconciles a move out of a cached suffix when the status total did not change', async () => {
  rows[55].status = 'wish';
  rows.push({ ...rows[0], id: '200' });
  const progress = await run(records(75));
  expect(progress.reused).toBe(0);
  expect(progress.items.filter(row => row.id === rows[55].id)).toEqual([rows[55]]);
  expect(progress.items).toContainEqual(rows.at(-1));
});

it('resumes only after checking the first and last saved pages', async () => {
  const pending = { items: rows.slice(0, 60), totals: { collect: 75 }, reused: 0 };
  expect((await run(undefined, pending)).items).toEqual(rows);
  expect(starts()).toEqual([0, 45, 60]);
  page.mockClear();
  rows = records(75);
  rows[50].id = '999';
  const progress = await run(undefined, pending);
  expect(progress.reused).toBe(0);
  expect(progress.items).toEqual(rows);
});

it('never checkpoints an incomplete or anonymous fallback page as verified', async () => {
  const progress = empty();
  page.mockResolvedValueOnce({ items: rows.slice(0, 15), total: 75, nextStart: 15 })
    .mockResolvedValueOnce({ items: rows.slice(15), partial: true, warnings: ['stale session'], nextStart: null });
  await expect(run(undefined, undefined, progress)).rejects.toThrow('stale session');
  expect(progress.items).toEqual(rows.slice(0, 15));
  expect(page).toHaveBeenCalledTimes(2);
});
