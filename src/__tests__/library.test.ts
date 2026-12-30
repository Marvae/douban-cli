import { Command } from 'commander';
import { afterEach, expect, it, vi } from 'vitest';
import { registerLibraryCommand } from '../commands/library.ts';

const contents = vi.hoisted(() => vi.fn());
vi.mock('node:fs', async original => ({
  ...await original<typeof import('node:fs')>(),
  readFileSync: contents, lstatSync: () => ({ isFile: () => true })
}));

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const row = { id: '1', status: 'collect', rating: 4, title: '示例', kind: 'book', date: '2025-03-08', comment: 'private note', url: '', cover: '' };
async function run(...args: string[]) {
  const cli = new Command();
  registerLibraryCommand(cli);
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await cli.parseAsync(['library', 'test.json', ...args, '--json'], { from: 'user' });
  return log.mock.calls[0]?.[0] as string | undefined;
}

it('filters locally before paging and keeps partial coverage without exposing the account or notes', async () => {
  vi.stubGlobal('fetch', vi.fn());
  const items = [{ ...row, rating: 1 }, { ...row, id: '2' }, { ...row, id: '3' }];
  contents.mockReturnValue(JSON.stringify({ metadata: {
    count: 3, kind: 'book', userId: 'private-id', exported_at: '2026-01-01', partial: true
  }, items }));
  const output = await run('--read', '--year', '2025', '--min-rating', '3', '-n', '1', '--page', '2');
  expect(JSON.parse(output!)).toMatchObject({ partial: true, total: 2, hasMore: false, items: [{ id: '3' }] });
  expect(output).not.toContain('private');
  expect(fetch).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(2);
});

it.each([['collect', 1], ['wish', 0]] as const)('distinguishes an empty wish list from a %s-only export', async (status, exit) => {
  const metadata = { count: 0, kind: 'book', exported_at: '2026-01-01', partial: false, statuses: [status] };
  contents.mockReturnValue(JSON.stringify({ metadata, items: [] }));
  const result = await run('--wish');
  expect(process.exitCode ?? 0).toBe(exit);
  if (exit) expect(result).toBeUndefined();
  else expect(JSON.parse(result!).total).toBe(0);
});

it('rejects a truncated file instead of returning a misleading empty match', async () => {
  contents.mockReturnValue(JSON.stringify({ metadata: { count: 2, kind: 'book', exported_at: '2026-01-01', partial: false }, items: [row] }));
  expect(await run('missing')).toBeUndefined();
  expect(process.exitCode).toBe(1);
});
