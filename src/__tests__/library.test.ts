import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, expect, it, vi } from 'vitest';
import { registerLibraryCommand } from '../commands/library.ts';
import { tempDir } from './temp-dir.ts';

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const row = { id: '1', status: 'collect', rating: 4, title: '示例', kind: 'book', date: '2025-03-08', comment: 'private note', url: '', cover: '' };
async function run(items: typeof row[], overrides: object, ...args: string[]) {
  const file = join(tempDir(), 'books.json');
  const metadata = { count: items.length, kind: 'book', exported_at: '2026-01-01', partial: false, ...overrides };
  writeFileSync(file, JSON.stringify({ metadata, items }));
  vi.stubGlobal('fetch', vi.fn());
  const cli = new Command();
  registerLibraryCommand(cli);
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await cli.parseAsync(['library', file, ...args, '--json'], { from: 'user' });
  expect(fetch).not.toHaveBeenCalled();
  return log.mock.calls[0]?.[0] as string | undefined;
}

it('filters before paging and keeps partial coverage without exposing the account or notes', async () => {
  const items = [{ ...row, rating: 1 }, { ...row, id: '2' }, { ...row, id: '3' }];
  const output = await run(items, { userId: 'private-id', partial: true }, '--read', '--year', '2025', '--min-rating', '3', '-n', '1', '--page', '2');
  expect(JSON.parse(output!)).toMatchObject({ partial: true, total: 2, hasMore: false, items: [{ id: '3' }] });
  expect(output).not.toContain('private');
  expect(process.exitCode).toBe(2);
});

it.each([['collect', 1], ['wish', 0]] as const)('distinguishes an empty wish list from a %s-only export', async (status, exit) => {
  const result = await run([], { statuses: [status] }, '--wish');
  expect(process.exitCode ?? 0).toBe(exit);
  if (exit) expect(result).toBeUndefined();
  else expect(JSON.parse(result!).total).toBe(0);
});

it('rejects a truncated file instead of returning a misleading empty match', async () => {
  expect(await run([row], { count: 2 }, 'missing')).toBeUndefined();
  expect(process.exitCode).toBe(1);
});
