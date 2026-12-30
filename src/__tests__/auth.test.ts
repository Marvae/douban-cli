import {
  existsSync, lstatSync, mkdirSync, readFileSync, renameSync, symlinkSync, utimesSync, writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCookieHeader, parseNetscapeCookies } from '../auth/cookies.ts';
import { tempDir } from './temp-dir.ts';

function netscape(name: string, value: string, domain = '.douban.com', subdomains = true, path = '/', expires = Math.floor(Date.now() / 1000) + 3600) {
  return `${domain}\t${subdomains ? 'TRUE' : 'FALSE'}\t${path}\tTRUE\t${expires}\t${name}\t${value}`;
}

describe('manual cookie formats', () => {
  it('keeps only login fields and accepts a single trailing newline', () => {
    expect(parseCookieHeader('Cookie: bid=unused; ck=token; dbcl2="account"; ll="108288"'))
      .toEqual({ dbcl2: 'account', ck: 'token' });
    expect(parseCookieHeader('dbcl2=account')).toEqual({ dbcl2: 'account' });
    expect(parseCookieHeader('dbcl2=account; ck=token\r\n')).toEqual({ dbcl2: 'account', ck: 'token' });
  });

  it.each([
    ['missing dbcl2', 'bid=unused; ck=token'],
    ['duplicate dbcl2', 'dbcl2=first; dbcl2=second'],
    ['duplicate ck', 'dbcl2=account; ck=first; ck=second'],
    ['unbalanced quotes', 'dbcl2="account'],
    ['header injection', 'dbcl2=account\r\nX-Test: injected'],
    ['multiple trailing lines', 'dbcl2=account\n\n'],
    ['malformed segment', 'dbcl2=account; invalid-segment'],
    ['oversized input', `dbcl2=${'x'.repeat(16 * 1024)}`]
  ])('rejects unsafe headers: %s', (_label, header) => {
    expect(parseCookieHeader(header)).toBeNull();
  });

  it('recognizes scoped, HttpOnly and host-only Netscape cookies', () => {
    const contents = [
      '# Netscape HTTP Cookie File', netscape('dbcl2', 'wrong', '.example.com'),
      netscape('dbcl2', '"account"', '#HttpOnly_.douban.com'), netscape('ck', 'token')
    ];
    expect(parseNetscapeCookies(contents.join('\n'))).toEqual({ dbcl2: 'account', ck: 'token' });
    expect(parseNetscapeCookies(netscape('dbcl2', 'account', 'www.douban.com', false))).toEqual({ dbcl2: 'account' });
  });

  it.each([
    ['expired', netscape('dbcl2', 'old', '.douban.com', true, '/', 1)],
    ['wrong domain', netscape('dbcl2', 'x', '.example.com')],
    ['unrelated subdomain', netscape('dbcl2', 'x', 'accounts.douban.com')],
    ['root host-only', netscape('dbcl2', 'x', 'douban.com', false)],
    ['empty leading label', netscape('dbcl2', 'x', '..douban.com')],
    ['double dot', netscape('dbcl2', 'x', 'a..douban.com')],
    ['control character', netscape('dbcl2', 'x', '\0.douban.com')],
    ['wrong path', netscape('dbcl2', 'x', '.douban.com', true, '/accounts')],
    ['duplicate dbcl2', [netscape('dbcl2', 'first'), netscape('dbcl2', 'second')].join('\n')]
  ])('rejects invalid Netscape cookies: %s', (_label, contents) => {
    expect(parseNetscapeCookies(contents)).toBeNull();
  });
});

let home: string, cache: string, legacy: string;
let auth: typeof import('../auth/index.ts');
const request = vi.fn<typeof fetch>();
const getCookies = vi.fn();
const question = vi.fn();
const spawn = vi.fn();
const originalTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
const profile = (id = 'alice', name = 'Alice') => new Response(
  `<title>${name}</title><a class="lnk-mine" href="https://www.douban.com/people/${id}/">${name}</a>`
);
const stdin = (text: string, isTTY = false) => Object.assign(Readable.from([text]), { isTTY });
const browser = { browser: 'chrome' } as const;
const cookie = (name: string, value: string, source = {}) => ({ name, value, source: { ...browser, ...source } });
const sentCookie = () => new Headers(request.mock.calls[0][1]?.headers).get('Cookie');
const errors = () => vi.mocked(console.error).mock.calls.flat().join('\n');

async function run(...args: string[]) {
  const { registerAuthCommands } = await import('../commands/auth.ts');
  const cli = new Command();
  registerAuthCommands(cli);
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  await cli.parseAsync([...args, '--json'], { from: 'user' });
  return String(log.mock.calls[0][0]);
}

async function seedCache() {
  getCookies.mockResolvedValue({ cookies: [cookie('dbcl2', 'sample')], warnings: [] });
  await auth.loginFromBrowserCookies(browser);
  request.mockClear();
}

describe('authentication', () => {
  beforeEach(async () => {
    home = tempDir();
    cache = join(home, 'storage', 'auth.json');
    legacy = join(home, '.douban-cli-auth.json');
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('DOUBAN_DEBUG', '0');
    vi.stubEnv('DOUBAN_CLI_HOME', dirname(cache));
    vi.stubGlobal('fetch', request.mockImplementation(async () => profile()));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // A discarded expired session is remembered for the lifetime of the CLI process.
    vi.resetModules();
    vi.doMock('@steipete/sweet-cookie', () => ({ getCookies }));
    vi.doMock('node:child_process', () => ({ spawnSync: spawn }));
    vi.doMock('node:readline/promises', () => ({ default: { createInterface: () => ({ question, close: vi.fn() }) } }));
    auth = await import('../auth/index.ts');
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetAllMocks();
    vi.restoreAllMocks();
    vi.doUnmock('@steipete/sweet-cookie');
    vi.doUnmock('node:child_process');
    vi.doUnmock('node:readline/promises');
    if (originalTTY) Object.defineProperty(process.stdin, 'isTTY', originalTTY);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
  });

  it('never scans browsers or connects implicitly without a cache', async () => {
    await expect(auth.getOptionalSessionCookies()).resolves.toBeUndefined();
    await expect(auth.ensureAuth()).rejects.toThrow('还没有登录豆瓣');
    expect(getCookies).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('ignores malformed caches and invalid storage settings on optional reads', async () => {
    mkdirSync(dirname(cache));
    writeFileSync(cache, '{broken-cache', { mode: 0o600 });
    await expect(auth.getOptionalSessionCookies()).resolves.toBeUndefined();
    vi.stubEnv('DOUBAN_CLI_HOME', 'invalid-relative-path');
    await expect(auth.getOptionalSessionCookies()).resolves.toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps an unreadable cache path intact', async () => {
    mkdirSync(cache, { recursive: true });
    await expect(auth.getOptionalSessionCookies()).resolves.toBeUndefined();
    await expect(auth.detectAuthSession()).resolves.toBeNull();
    expect(lstatSync(cache).isDirectory()).toBe(true);
    expect(errors()).toContain('登录缓存不是普通文件');
  });

  it.each(['stdin', 'file'])('verifies %s once and reuses only the private login fields offline', async source => {
    const file = join(home, 'cookies.txt');
    if (source === 'file') writeFileSync(file, [
      '# Netscape HTTP Cookie File', netscape('dbcl2', '"manual-account"', '#HttpOnly_.douban.com'), netscape('ck', 'manual-csrf')
    ].join('\n'));
    const session = source === 'file' ? await auth.loginFromCookieFile(file)
      : await auth.loginFromCookieStdin(stdin('Cookie: dbcl2="manual-account"; ck=manual-csrf; bid=discarded\n'));
    expect(session).toMatchObject({ source: `Manual ${source}`, accountId: 'alice', accountName: 'Alice' });
    expect(sentCookie()).toBe('dbcl2=manual-account; ck=manual-csrf');
    expect(readFileSync(cache, 'utf8')).not.toMatch(/manual-account|manual-csrf/);
    await expect(auth.getOptionalSessionCookies()).resolves.toBe(sentCookie());
    expect(request).toHaveBeenCalledOnce();
  });

  it('rejects TTY, empty, oversized and injected stdin before verification', async () => {
    await expect(auth.loginFromCookieStdin(stdin('dbcl2=x', true))).rejects.toThrow('只接受管道或重定向输入');
    await expect(auth.loginFromCookieStdin(stdin(''))).rejects.toThrow('标准输入为空');
    await expect(auth.loginFromCookieStdin(stdin(`dbcl2=${'x'.repeat(16 * 1024)}`))).rejects.toThrow('16 KiB');
    await expect(auth.loginFromCookieStdin(stdin('dbcl2=x\nX-Test: injected'))).rejects.toThrow('标准输入无效');
    expect(request).not.toHaveBeenCalled();
    expect(existsSync(cache)).toBe(false);
  });

  it('rejects directories, symlinks and oversized files before verification', async () => {
    const file = join(home, 'cookies.txt');
    const link = join(home, 'linked.txt');
    writeFileSync(file, netscape('dbcl2', 'file-account'));
    symlinkSync(file, link);
    await expect(auth.loginFromCookieFile(home)).rejects.toThrow('必须是普通文件');
    await expect(auth.loginFromCookieFile(link)).rejects.toThrow('不能是符号链接');
    writeFileSync(file, 'x'.repeat(128 * 1024 + 1));
    await expect(auth.loginFromCookieFile(file)).rejects.toThrow('128 KiB');
    expect(request).not.toHaveBeenCalled();
    expect(existsSync(cache)).toBe(false);
  });

  it('does not cache or print manually supplied cookies when verification fails', async () => {
    request.mockResolvedValueOnce(new Response('unauthorized', { status: 401 }));
    await expect(auth.loginFromCookieStdin(stdin('dbcl2=must-not-leak; ck=private')))
      .rejects.toMatchObject({ code: 'HTTP_STATUS', status: 401 });
    expect(existsSync(cache)).toBe(false);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('keeps cookies out of login JSON', async () => {
    const file = join(home, 'cookies.txt');
    writeFileSync(file, [netscape('dbcl2', 'json-account'), netscape('ck', 'json-csrf')].join('\n'));
    const output = await run('login', '--cookie-file', file);
    expect(JSON.parse(output)).toMatchObject({ source: 'Manual file', accountId: 'alice', accountName: 'Alice' });
    expect(output).not.toMatch(/json-account|json-csrf|dbcl2|cookies/);
  });

  it('reads one explicit browser profile and stores its identity privately', async () => {
    const source = { profile: 'Profile 2' };
    getCookies.mockResolvedValue({ cookies: [
      cookie('dbcl2', '"browser-secret"', source), cookie('ck', 'csrf-secret', source), cookie('bid', 'discarded', source)
    ], warnings: [] });
    const session = await auth.loginFromBrowserCookies({ ...browser, ...source });
    expect(getCookies).toHaveBeenCalledWith(expect.objectContaining({
      names: ['dbcl2', 'ck'], browsers: ['chrome'], mode: 'first', timeoutMs: 60_000,
      chromiumBrowser: 'chrome', chromeProfile: 'Profile 2'
    }));
    expect(sentCookie()).toBe('dbcl2=browser-secret; ck=csrf-secret');
    expect(session).toMatchObject({ source: 'Chrome (Profile 2)', accountId: 'alice', accountName: 'Alice' });
    const text = readFileSync(cache, 'utf8');
    expect(text).not.toMatch(/browser-secret|csrf-secret/);
    const payload = JSON.parse(text);
    expect(payload.version).toBe(2);
    expect(payload).not.toHaveProperty('source');
    expect(payload).not.toHaveProperty('updatedAt');
    expect(lstatSync(cache).mode & 0o777).toBe(0o600);
    expect(lstatSync(dirname(cache)).mode & 0o777).toBe(0o700);
  });

  it('detects a new Chromium login from metadata without reading the Keychain', async () => {
    const directory = join(home, 'Library', 'Application Support', 'Dia', 'User Data', 'Default');
    mkdirSync(directory, { recursive: true });
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(directory, 'Cookies'));
    // Real Chromium timestamps exceed Number.MAX_SAFE_INTEGER.
    db.exec(`CREATE TABLE cookies (host_key TEXT, name TEXT, path TEXT, creation_utc INTEGER, expires_utc INTEGER, encrypted_value BLOB);
      INSERT INTO cookies VALUES ('.douban.com', 'dbcl2', '/', 13408000000000000, 13410000000000000, x'00')`);
    const stamp = () => auth.storedDoubanLoginStamp('dia', undefined, 'darwin', home);
    const saved = await stamp();
    expect(saved).toEqual(expect.any(String));
    db.exec('UPDATE cookies SET expires_utc = 13410000000000001');
    await expect(stamp()).resolves.not.toBe(saved);
    db.exec('DELETE FROM cookies');
    db.close();
    await expect(stamp()).resolves.toBeNull();
    await expect(auth.storedDoubanLoginStamp('dia', 'Profile 2', 'darwin', home)).resolves.toBeUndefined();
    await expect(auth.storedDoubanLoginStamp('firefox', undefined, 'darwin', home)).resolves.toBeUndefined();
    await expect(auth.storedDoubanLoginStamp('dia', undefined, 'linux', home)).resolves.toBeUndefined();
  });

  describe('browser login', () => {
    const tty = (value: boolean) => Object.defineProperty(process.stdin, 'isTTY', { value, configurable: true });
    beforeEach(() => {
      tty(true);
      spawn.mockReturnValue({ status: 0 });
      question.mockResolvedValue('');
      getCookies.mockResolvedValue({ cookies: [cookie('dbcl2', 'sample')], warnings: [] });
    });

    it('opens a browser only when explicitly requested', async () => {
      await auth.loginWithBrowser(browser);
      expect(spawn).not.toHaveBeenCalled();
      expect(getCookies).toHaveBeenCalledOnce();
      expect(question).toHaveBeenCalledOnce();
      await auth.loginWithBrowser({ ...browser, open: true });
      expect(spawn).toHaveBeenCalledOnce();
      expect(getCookies).toHaveBeenCalledTimes(2);
      expect(question).toHaveBeenCalledTimes(2);
    });

    it('does not re-prompt on an empty read, opens before requesting access and honors cancellation', async () => {
      for (const reply of ['', 'o', '', 'n']) question.mockResolvedValueOnce(reply);
      getCookies.mockResolvedValue({ cookies: [], warnings: [] });
      await expect(auth.loginWithBrowser(browser)).rejects.toThrow('未从 Chrome 读到');
      expect(spawn).not.toHaveBeenCalled();
      expect(getCookies).toHaveBeenCalledOnce();
      expect(question).toHaveBeenCalledOnce();
      getCookies.mockClear();
      question.mockClear();
      await expect(auth.loginWithBrowser(browser)).rejects.toThrow('未从 Chrome 读到');
      expect(spawn).toHaveBeenCalledBefore(getCookies);
      expect(question).toHaveBeenCalledTimes(2);
      await expect(auth.loginWithBrowser(browser)).rejects.toThrow('已取消');
      expect(spawn).toHaveBeenCalledOnce();
      expect(getCookies).toHaveBeenCalledOnce();
      expect(request).not.toHaveBeenCalled();
      expect(existsSync(cache)).toBe(false);
    });

    it('waits until the browser saves a login before requesting Keychain access', async () => {
      const provider = await import('../auth/browser-cookies.ts');
      vi.spyOn(provider, 'storedDoubanLoginStamp').mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue('saved');
      vi.useFakeTimers();
      const login = auth.loginWithBrowser({ ...browser, open: true });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(login).resolves.toMatchObject({ accountId: 'alice' });
      expect(getCookies).toHaveBeenCalledOnce();
    });

    it('never requests Keychain access if an empty store becomes unreadable', async () => {
      const provider = await import('../auth/browser-cookies.ts');
      vi.spyOn(provider, 'storedDoubanLoginStamp').mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(undefined);
      vi.useFakeTimers();
      const failure = expect(auth.loginWithBrowser({ browser: 'dia' })).rejects.toThrow('尚未保存');
      await vi.advanceTimersByTimeAsync(35_000);
      await failure;
      expect(getCookies).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    });

    it('reports a Safari permission error without opening a page or exposing local paths', async () => {
      getCookies.mockResolvedValue({ cookies: [], warnings: [
        "Failed to read Safari cookies: EPERM: operation not permitted, open '/Users/someone/Library/Cookies/Cookies.binarycookies'"
      ] });
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
      try {
        Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
        const login = auth.loginWithBrowser({ browser: 'safari' });
        await expect(login).rejects.toThrow('完全磁盘访问权限');
        await expect(login).rejects.not.toThrow('/Users/');
      } finally {
        Object.defineProperty(process, 'platform', platform);
      }
      expect(console.error).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
      expect(getCookies).toHaveBeenCalledOnce();
    });

    it.each([
      [false, { open: true }, '需要交互式终端'],
      [true, { ...browser, profile: 'Profile 2', open: true }, '--open 无法保证打开指定浏览器 profile']
    ] as const)('rejects invalid login before prompting or opening (tty: %s)', async (interactive, options, message) => {
      tty(interactive);
      await expect(auth.loginWithBrowser(options)).rejects.toThrow(message);
      expect(spawn).not.toHaveBeenCalled();
      expect(question).not.toHaveBeenCalled();
      expect(getCookies).not.toHaveBeenCalled();
    });
  });

  it('targets the selected browser and redirects to the account page', () => {
    const url = 'https://accounts.douban.com/passport/login?redir=https://www.douban.com/mine/';
    const dia = auth.browserFromSystemIdentifier('company.thebrowser.dia');
    expect(dia).toBe('dia');
    expect(auth.resolveLoginLaunchCommand('darwin', dia).args).toEqual(['-b', 'company.thebrowser.dia', url]);
    expect(auth.browserFromSystemIdentifier('company.thebrowser.Browser')).toBeUndefined();
    expect(auth.resolveLoginLaunchCommand('darwin', 'chrome')).toEqual({ command: 'open', args: ['-b', 'com.google.Chrome', url] });
  });

  it('redacts returned cookies from provider warnings even in debug mode', async () => {
    vi.stubEnv('DOUBAN_DEBUG', '1');
    vi.resetModules();
    auth = await import('../auth/index.ts');
    getCookies.mockResolvedValue({
      cookies: [cookie('dbcl2', 'browser-secret'), cookie('ck', 'csrf-secret')],
      warnings: ['Keychain warning for browser-secret and csrf-secret']
    });
    await auth.loginFromBrowserCookies(browser);
    expect(errors()).toContain('Keychain warning');
    expect(errors()).toContain('[REDACTED]');
    expect(errors()).not.toMatch(/browser-secret|csrf-secret/);
  });

  it('distinguishes a broken provider from an empty cookie store', async () => {
    vi.doMock('@steipete/sweet-cookie', () => ({}));
    await expect(auth.loginFromBrowserCookies(browser)).rejects.toThrow('加载浏览器 Cookie 组件失败');
  });

  it.each([
    ['array result', []],
    ['invalid result shape', { cookies: 'not-an-array', warnings: [] }],
    ['non-string warning', { cookies: [cookie('dbcl2', 'unused')], warnings: [{ message: 'unexpected' }] }]
  ])('fails closed for %s from the cookie provider', async (_label, result) => {
    getCookies.mockResolvedValue(result);
    await expect(auth.loginFromBrowserCookies(browser)).rejects.toThrow('读取 Chrome 的 Cookie 失败');
    expect(request).not.toHaveBeenCalled();
    expect(existsSync(cache)).toBe(false);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('does not combine cookies from different profiles, even after verification fails', async () => {
    getCookies.mockResolvedValue({ cookies: [
      cookie('dbcl2', 'account', { profile: 'Default' }), cookie('ck', 'token', { profile: 'Work' })
    ], warnings: [] });
    request.mockResolvedValue(new Response('unauthorized', { status: 401 }));
    await expect(auth.loginFromBrowserCookies(browser)).rejects.toMatchObject({ code: 'HTTP_STATUS', status: 401 });
    expect(request).toHaveBeenCalledOnce();
    expect(sentCookie()).toBe('dbcl2=account');
    expect(existsSync(cache)).toBe(false);
  });

  it('rejects browser cookie values that could inject header fields', async () => {
    getCookies.mockResolvedValue({ cookies: [cookie('dbcl2', 'secret\r\nX-Test: injected')], warnings: [] });
    await expect(auth.loginFromBrowserCookies(browser)).rejects.toThrow('未找到可验证的豆瓣登录态');
    expect(request).not.toHaveBeenCalled();
    expect(existsSync(cache)).toBe(false);
  });

  it('does not combine distinct stores with the same profile name', async () => {
    getCookies.mockResolvedValue({ cookies: [
      cookie('dbcl2', 'account', { profile: 'Default', storeId: 'first' }),
      cookie('ck', 'token', { profile: 'Default', storeId: 'other' })
    ], warnings: [] });
    await auth.loginFromBrowserCookies(browser);
    expect(request).toHaveBeenCalledOnce();
    expect(sentCookie()).toBe('dbcl2=account');
  });

  it('rejects ambiguous accounts instead of choosing the first browser', async () => {
    getCookies.mockImplementation(async ({ browsers: [name] }) => ({
      cookies: ['chrome', 'firefox'].includes(name) ? [cookie('dbcl2', name, { browser: name }), cookie('ck', `${name}-token`, { browser: name })] : [],
      warnings: []
    }));
    request.mockImplementation(async (_, init) => new Headers(init?.headers).get('Cookie')?.includes('dbcl2=chrome')
      ? profile() : profile('bob', 'Bob'));
    await expect(auth.loginFromBrowserCookies({})).rejects.toThrow('检测到多个豆瓣账号');
    expect(existsSync(cache)).toBe(false);
  });

  it('blocks a cached session when the verified account changes', async () => {
    await seedCache();
    request.mockResolvedValueOnce(profile('bob', 'Bob'));
    await expect(auth.ensureAuth()).rejects.toThrow('登录账号校验失败');
    expect(existsSync(cache)).toBe(false);
  });

  it('migrates a valid legacy cache regardless of file mtime', async () => {
    await seedCache();
    renameSync(cache, legacy);
    utimesSync(legacy, new Date('2000-01-01'), new Date('2000-01-01'));
    await expect(auth.detectAuthSession()).resolves.toMatchObject({ accountId: 'alice', accountName: 'Alice' });
    expect(existsSync(cache)).toBe(true);
    expect(existsSync(legacy)).toBe(false);
  });

  it('continues reading version 1 encrypted caches', async () => {
    await seedCache();
    const payload = JSON.parse(readFileSync(cache, 'utf8'));
    writeFileSync(cache, JSON.stringify({ ...payload, version: 1, source: 'Chrome', updatedAt: new Date().toISOString() }));
    await expect(auth.detectAuthSession()).resolves.toMatchObject({ accountId: 'alice' });
  });

  it('keeps using the legacy cache if migration cannot create the new path', async () => {
    await seedCache();
    renameSync(cache, legacy);
    const blocked = join(home, 'blocked');
    writeFileSync(blocked, 'not a directory');
    vi.stubEnv('DOUBAN_CLI_HOME', join(blocked, 'storage'));
    await expect(auth.detectAuthSession()).resolves.toMatchObject({ accountId: 'alice' });
    expect(existsSync(legacy)).toBe(true);
    expect(errors()).toContain('迁移登录缓存失败');
  });

  it('expires a stale session even with fresh mtime, including on optional reads', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    await seedCache();
    vi.setSystemTime(new Date('2026-02-01T00:00:01Z'));
    utimesSync(cache, new Date(), new Date());
    await expect(auth.getOptionalSessionCookies()).resolves.toBeUndefined();
    expect(existsSync(cache)).toBe(false);
    await expect(auth.ensureAuth()).rejects.toThrow('本地登录已过期');
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects a timestamp beyond the allowed future clock skew', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:10:01Z'));
    await seedCache();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    await expect(auth.detectAuthSession()).resolves.toBeNull();
    expect(existsSync(cache)).toBe(false);
  });

  it('logs out without needing to parse either cache', async () => {
    mkdirSync(dirname(cache));
    writeFileSync(cache, '{broken-new-json', { mode: 0o600 });
    writeFileSync(legacy, '{broken-legacy-json', { mode: 0o600 });
    expect(JSON.parse(await run('logout'))).toMatchObject({ ok: true });
    expect(existsSync(cache)).toBe(false);
    expect(existsSync(legacy)).toBe(false);
  });
});
