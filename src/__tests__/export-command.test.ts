import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registerExportCommands } from '../commands/export.ts';
import { registerLibraryCommand } from '../commands/library.ts';
import { registerSyncCommands } from '../commands/sync.ts';
import * as timing from '../utils/timing.ts';
import { tempDir } from './temp-dir.ts';

const { ensureAuth, getOptionalSessionCookies, getPage } = vi.hoisted(() => ({
  ensureAuth: vi.fn(), getOptionalSessionCookies: vi.fn(), getPage: vi.fn()
}));
vi.mock('../auth/index.js', () => ({ ensureAuth, getOptionalSessionCookies }));
vi.mock('../api/collection.js', () => ({ getUserCollectionPageWithSession: getPage }));
vi.mock('../storage/config.js', () => ({ readConfig: () => ({}) }));

let dir: string;
const file = (name: string) => join(dir, name);
const read = (name: string) => readFileSync(file(name), 'utf8');
const output = () => JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0]);
const entry = (id: string, overrides = {}) => ({
  kind: 'movie', id, title: `Title ${id}`, url: `https://movie.douban.com/subject/${id}/`,
  rating: 4, date: '2026-08-10', comment: 'private note', cover: '', ...overrides
});
const page = (items: unknown[], extra = {}) => ({
  items, total: items.length, nextStart: null, partial: false, warnings: [], ...extra
});

beforeEach(() => {
  dir = tempDir();
  ensureAuth.mockResolvedValue({ accountId: 'alice', cookies: 'dbcl2=fixture' });
  getOptionalSessionCookies.mockResolvedValue('dbcl2=fixture');
  vi.spyOn(timing, 'sleep').mockResolvedValue(undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  process.exitCode = undefined;
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function run(...args: string[]) {
  process.exitCode = undefined;
  vi.mocked(console.log).mockClear();
  const cli = new Command().exitOverride();
  const book = cli.command('book');
  registerExportCommands(cli, book);
  registerSyncCommands(cli, book);
  registerLibraryCommand(cli);
  await cli.parseAsync(args, { from: 'user' });
  return process.exitCode ?? 0;
}

it('backs up each status with the verified session and paced requests', async () => {
  getPage.mockResolvedValueOnce(page([entry('1')])).mockResolvedValueOnce(page([entry('2')])).mockResolvedValueOnce(page([]));
  expect(await run('export', '-o', file('movies.md'), '--delay', '2')).toBe(0);
  expect(getPage.mock.calls.map(([opts]) => opts.status)).toEqual(['collect', 'wish', 'do']);
  for (const [opts, cookies] of getPage.mock.calls) {
    expect(opts).toMatchObject({ userId: 'alice', pageDelayMs: 2000 });
    expect(cookies).toBe('dbcl2=fixture');
  }
  expect(timing.sleep).toHaveBeenCalledTimes(2);
  expect(read('movies.md')).toContain('1. **Title 1** · ★★★★ · 2026-08-10');
  expect(read('movies.md')).toContain('## 在看（0）');
});

it('exports one book status and neutralizes spreadsheet formulas', async () => {
  getPage.mockResolvedValueOnce(page([entry('7', { kind: 'book', title: '=HYPERLINK("x")' })]));
  await run('book', 'export', 'bob', '--reading', '-o', file('reading.csv'));
  expect(ensureAuth).not.toHaveBeenCalled();
  expect(getPage).toHaveBeenCalledOnce();
  expect(getPage.mock.calls[0][0]).toMatchObject({ kind: 'book', userId: 'bob', status: 'do' });
  expect(read('reading.csv').split('\n')[0]).toBe('"id","title","status","rating","date","comment","url"');
  expect(read('reading.csv')).toContain(`"'=HYPERLINK(""x"")"`);
});

it.each(['json', 'csv', 'md'])('excludes private fields from anonymous brief %s exports', async ext => {
  getPage.mockResolvedValueOnce(page([entry('7', { date: '1999-12-31', cover: 'private link' })]));
  const name = `list.${ext}`;
  await run('export', 'alice', '--watched', '--anonymous', '--brief', '-o', file(name));
  expect(ensureAuth).not.toHaveBeenCalled();
  expect(getOptionalSessionCookies).not.toHaveBeenCalled();
  expect(getPage).toHaveBeenCalledWith(expect.objectContaining({ status: 'collect', userId: 'alice' }), undefined);
  expect(read(name)).toContain('Title 7');
  expect(read(name)).not.toMatch(/private|alice|1999-12-31/);
});

it('keeps the old backup and returns the actual partial path without leaking account details', async () => {
  writeFileSync(file('books.json'), 'previous');
  getPage.mockResolvedValueOnce(page([entry('7')], { partial: true, warnings: ['error reading /people/alice/'] }));
  expect(await run('book', 'export', '--read', '--json', '--brief', '-o', file('books.json'))).toBe(2);
  expect(output()).toMatchObject({ partial: true, count: 1, path: file('books.partial.json') });
  expect(read('books.json')).toBe('previous');
  expect(read('books.partial.json')).not.toContain('alice');
  expect(JSON.parse(read('books.partial.json')).metadata.statuses).toEqual(['collect']);
});

it('keeps earlier statuses when the limit truncates one and a later one fails', async () => {
  getPage.mockResolvedValueOnce(page([entry('1'), entry('2')], { nextStart: 2 })).mockRejectedValueOnce(new Error('HTTP 403'));
  expect(await run('export', '-o', file('movies.json'), '-n', '2')).toBe(2);
  const backup = JSON.parse(read('movies.partial.json'));
  expect(backup.items).toMatchObject([{ id: '1', status: 'collect' }, { id: '2', status: 'collect' }]);
  expect(backup.metadata.partial).toBe(true);
  expect(backup.metadata.statuses).toEqual(['collect']);
  expect(await run('library', file('movies.partial.json'), '--wish', '--json')).toBe(1);
  expect(backup.metadata.warnings).toEqual([expect.stringContaining('只导出了前 2 条'), expect.stringContaining('HTTP 403')]);
  expect(getPage).toHaveBeenCalledTimes(2);
});

it.each([false, true])('protects a working sync snapshot from export (partial: %s)', async partial => {
  const snapshot = file(partial ? 'movies.partial.json' : 'movies.json');
  getPage.mockImplementation(async ({ status }) => page(status === 'wish' ? [entry('2')] : []));
  expect(await run('sync', '-o', snapshot, '--json')).toBe(0);
  const before = readFileSync(snapshot);
  getPage.mockResolvedValueOnce(page([entry('1')], { nextStart: partial ? 1 : null }));
  expect(await run('export', '--watched', '-n', '1', '-o', file('movies.json'))).toBe(1);
  expect(readFileSync(snapshot)).toEqual(before);
  expect(await run('library', snapshot, '--wish', '--json')).toBe(0);
  expect(output()).toMatchObject({ total: 1, items: [{ id: '2' }] });
  expect(await run('sync', '-o', snapshot, '--json')).toBe(0);
  expect(output().changes).toEqual({ added: 0, updated: 0, removed: 0 });
});

it('stops on an interrupted book page and writes only a partial CSV', async () => {
  getPage.mockResolvedValueOnce(page([entry('7')], { interrupted: true, partial: true, warnings: ['HTTP 429'] }));
  expect(await run('book', 'export', '-o', file('my.books.csv'))).toBe(2);
  expect(getPage).toHaveBeenCalledOnce();
  expect(readdirSync(dir)).toEqual(['my.books.partial.csv']);
  const original = read('my.books.partial.csv');
  getPage.mockResolvedValueOnce(page([entry('8')], { nextStart: 1 }));
  expect(await run('book', 'export', '--read', '-o', file('my.books.csv'))).toBe(1);
  expect(read('my.books.partial.csv')).toBe(original);
});

it('keeps an interrupted sync separate and publishes it only after recovery', async () => {
  const sync = () => run('sync', '-o', file('movies.json'), '--json');
  getPage.mockResolvedValue(page([]));
  expect(await sync()).toBe(0);
  const before = read('movies.json');
  getPage.mockResolvedValueOnce(page([entry('1')])).mockRejectedValueOnce(new Error('offline'));
  expect(await sync()).toBe(2);
  expect(read('movies.json')).toEqual(before);
  expect(output()).toMatchObject({ partial: true, path: file('movies.pending.json'), count: 1 });
  expect(JSON.parse(read('movies.pending.json')).items).toMatchObject([{ id: '1' }]);
  getPage.mockResolvedValueOnce(page([entry('1')]));
  expect(await sync()).toBe(0);
  expect(output().changes.added).toBe(1);
  expect(JSON.parse(read('movies.json')).items).toMatchObject([{ id: '1' }]);
  expect(existsSync(file('movies.pending.json'))).toBe(false);
});

it('protects another account’s JSON backup even without a file extension', async () => {
  getPage.mockResolvedValue(page([entry('1')]));
  const args = ['--watched', '--anonymous', '-o', file('backup')];
  expect(await run('export', 'alice', ...args)).toBe(0);
  const before = read('backup');
  expect(await run('export', 'bob', ...args)).toBe(1);
  expect(read('backup')).toBe(before);
});

it('writes nothing when the first request fails', async () => {
  getPage.mockRejectedValueOnce(new Error('HTTP 403'));
  expect(await run('export', '-o', file('movies.json'))).toBe(1);
  expect(readdirSync(dir)).toEqual([]);
});

it.each([
  ['export', '--format', 'xml'], ['export', '--anonymous'],
  ['export', '--watched', '--wish'], ['book', 'export', '--wish', '--reading']
])('rejects invalid options before reading or writing: %s %s', async (...args) => {
  expect(await run(...args, '-o', file('x.json'))).toBe(1);
  expect(getPage).not.toHaveBeenCalled();
  expect(ensureAuth).not.toHaveBeenCalled();
  expect(readdirSync(dir)).toEqual([]);
});

it('excludes unrated and out-of-year records from the average', async () => {
  getPage.mockResolvedValueOnce(page([entry('1', { rating: 3 }), entry('2', { rating: 0 }), entry('3', { date: '2025-12-31' })]));
  await run('stats', '--year', '2026', '--json');
  expect(output()).toMatchObject({ user: { id: 'alice' }, year: 2026, total: 2, rated: 1, unrated: 1, avgScore: '3.00', metadata: { partial: false } });
  expect(output().byMonth[7]).toBe(2);
  expect(getPage.mock.calls[0][0]).toMatchObject({ status: 'collect', stopBefore: '2026-01-01' });
});

it('warns when the limit stops inside the year', async () => {
  getPage.mockResolvedValueOnce(page([entry('1'), entry('2')], { nextStart: 2 }));
  await run('book', 'stats', '--year', '2026', '-n', '2', '--json');
  expect(output().metadata).toMatchObject({ partial: true, warnings: [expect.stringContaining('只读取了最近 2 条读过记录')] });
});
