import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerCollectionCommands } from '../commands/collection.ts';
import { registerConfigCommand } from '../commands/config.ts';

const { page, ensureAuth, getOptionalSessionCookies } = vi.hoisted(() => ({
  page: vi.fn(), ensureAuth: vi.fn(), getOptionalSessionCookies: vi.fn()
}));
vi.mock('../api/collection.js', () => ({ getUserCollectionPageWithSession: page }));
vi.mock('../auth/index.js', () => ({ ensureAuth, getOptionalSessionCookies }));

const originalArgv = process.argv;
let home: string;
let configPath: string;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'douban-config-'));
  configPath = path.join(home, 'storage', 'config.json');
  vi.stubEnv('HOME', home);
  vi.stubEnv('DOUBAN_CLI_HOME', path.dirname(configPath));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  page.mockResolvedValue({ items: [], total: 0, nextStart: null, partial: false, warnings: [] });
});

afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = undefined;
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

async function run(...args: string[]) {
  const program = new Command().exitOverride();
  registerCollectionCommands(program, program.command('book'));
  registerConfigCommand(program);
  process.argv = ['node', 'douban', ...args];
  await program.parseAsync(process.argv);
}

const result = () => JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0]);
const firstPage = { kind: 'movie', userId: 'alice', status: 'collect', start: 0, count: 15 };

describe('collection and config commands', () => {
  it.each([
    [['user', 'alice', '--page', '3', '--limit', '10', '--json'], 'movie', 'collect'],
    [['book', 'user', 'alice', '--reading', '--page', '3', '--limit', '10'], 'book', 'do']
  ] as const)('reads only the requested page for %j with the local session', async (args, kind, status) => {
    page.mockResolvedValue({
      items: [{ kind, id: '42', title: 'Example', url: '', rating: 0, date: '', comment: '', cover: '' }],
      total: 100, nextStart: 30, partial: false, warnings: []
    });
    getOptionalSessionCookies.mockResolvedValue('dbcl2=alice');
    await run(...args);
    expect(page).toHaveBeenCalledOnce();
    expect(page).toHaveBeenCalledWith({ kind, userId: 'alice', status, start: 20, count: 10 }, 'dbcl2=alice');
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('42');
  });

  it('rejects conflicting collection status flags before fetching', async () => {
    await run('user', 'alice', '--wish', '--doing', '--json');
    expect(page).not.toHaveBeenCalled();
    expect(JSON.parse(vi.mocked(console.error).mock.calls[0][0]).error.code).toBe('INVALID_ARGUMENT');
    expect(process.exitCode).toBe(1);
  });

  it('uses the verified session identity for me without another profile lookup', async () => {
    ensureAuth.mockResolvedValue({ cookies: 'dbcl2=secret', accountId: 'alice' });
    getOptionalSessionCookies.mockResolvedValue('dbcl2=different-account');
    await run('me', '--json');
    expect(ensureAuth).toHaveBeenCalledOnce();
    expect(getOptionalSessionCookies).not.toHaveBeenCalled();
    expect(page).toHaveBeenCalledWith(firstPage, 'dbcl2=secret');
  });

  it.each([undefined, 'dbcl2=cached-account'])('reads the configured user with the optional session %s', async cookies => {
    await run('config', '--user', 'alice', '--json');
    getOptionalSessionCookies.mockResolvedValue(cookies);
    await run('me', '--meta');
    expect(result()).toMatchObject({ user: { id: 'alice' }, total: 0, nextStart: null, items: [], warnings: [], partial: false });
    expect(ensureAuth).not.toHaveBeenCalled();
    expect(page).toHaveBeenCalledWith(firstPage, cookies);
  });

  it('stores config in a private DOUBAN_CLI_HOME directory', async () => {
    await run('config', '--user', 'alice', '--json');
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({ user: 'alice' });
    expect(lstatSync(path.dirname(configPath)).mode & 0o777).toBe(0o700);
    expect(lstatSync(configPath).mode & 0o777).toBe(0o600);
  });

  it('ignores legacy login preferences without dropping the user', async () => {
    await run('config', '--user', 'alice', '--json');
    writeFileSync(configPath, JSON.stringify({ user: 'alice', login: { browser: 'arc', profile: 'Profile 2' } }));
    await run('config', '--json');
    expect(result()).toEqual({ user: 'alice' });
  });

  it('migrates the legacy config after validating the new copy', async () => {
    const legacy = path.join(home, '.douban-cli.json');
    writeFileSync(legacy, '{"user":"legacy-user"}\n');
    await run('config', '--json');
    expect(existsSync(legacy)).toBe(false);
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({ user: 'legacy-user' });
    expect(result()).toEqual({ user: 'legacy-user' });
  });
});
