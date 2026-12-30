import { existsSync, statSync } from 'node:fs';
import { Command } from 'commander';
import { getCurrentUserProfile } from '../api/account.js';
import { isReadBlocked } from '../api/common.js';
import { getNowShowing } from '../api/movie.js';
import { searchMovies } from '../api/search.js';
import { detectAuthSession, sessionExpiry } from '../auth/index.js';
import { resolveCliStoragePaths } from '../storage/paths.js';
import { withErrorHandler } from '../utils/error.js';

type CheckStatus = 'ok' | 'warn' | 'fail';
interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
}

function permissionCheck(name: string, file: string): Check {
  if (!existsSync(file)) return { name, status: 'ok', detail: '尚未创建' };
  if (process.platform === 'win32') return { name, status: 'ok', detail: file };
  const mode = statSync(file).mode & 0o777;
  return mode & 0o077
    ? { name, status: 'warn', detail: `${file} 权限为 ${mode.toString(8)}，建议 600` }
    : { name, status: 'ok', detail: file };
}

async function runDoctor(online: boolean) {
  // The CLI entry point rejects unsupported Node versions before dispatch.
  const checks: Check[] = [{ name: 'Node.js', status: 'ok', detail: process.versions.node }];

  const paths = resolveCliStoragePaths();
  checks.push(permissionCheck('登录缓存文件', paths.authCachePath));
  checks.push(permissionCheck('配置文件', paths.configPath));

  const session = await detectAuthSession().catch(() => null);
  if (!session) {
    checks.push({ name: '登录态', status: 'warn', detail: '未登录：公开查询可用，搜索容易被限流；运行 douban login' });
  } else {
    const { daysLeft, expiringSoon } = sessionExpiry(session.updatedAt);
    const who = session.accountName ? `${session.accountName} (${session.accountId})` : session.accountId || '未知账号';
    const expiry = daysLeft ? `${daysLeft} 天后过期` : '已过期';
    checks.push({ name: '登录态', status: expiringSoon ? 'warn' : 'ok', detail: `${who}，来源 ${session.source}，${expiry}${expiringSoon ? '，请重新运行 douban login' : ''}` });
  }

  const auth: { cached: boolean; verified: boolean | null } = { cached: Boolean(session), verified: null };
  if (!online) return { checks, auth };

  const probes: [string, () => Promise<string>][] = [
    ['公开接口', async () => `正在热映 ${(await getNowShowing(1)).length > 0 ? '可读取' : '为空'}`],
    [session ? '搜索（复用登录态）' : '搜索（匿名）', async () => {
      const items = await searchMovies('肖申克的救赎', 0, 1, { cookies: session?.cookies });
      return items.length > 0 ? '可用' : '无结果';
    }]
  ];
  if (session) probes.push(['登录验证', async () => {
    const profile = await getCurrentUserProfile(session.cookies).catch(error => {
      if (error?.code === 'AUTH_REQUIRED') auth.verified = false;
      throw error;
    });
    auth.verified = true;
    return `已登录为 ${profile.name} (${profile.id})`;
  }]);

  for (const [name, run] of probes) {
    try {
      checks.push({ name, status: 'ok', detail: await run() });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const detail = error instanceof Error && 'code' in error ? `[${error.code}] ${message}` : message;
      if (isReadBlocked(error)) {
        checks.push({ name, status: 'warn', detail: `${detail}，已停止在线检查` });
        break;
      }
      checks.push({ name, status: 'fail', detail });
    }
  }
  return { checks, auth };
}

export function registerDoctorCommand(program: Command): void {
  program
    .command('doctor')
    .helpGroup('工具:')
    .description('检查运行环境、登录态和文件权限（--online 再检查网络）')
    .option('--online', '检查公开接口、搜索和登录有效性，遇限流或安全验证即停止')
    .option('--json', '以 JSON 输出')
    .action(withErrorHandler({ command: 'doctor' }, async (opts) => {
      const { checks, auth } = await runDoctor(Boolean(opts.online));
      const ok = checks.every((check) => check.status !== 'fail');
      if (opts.json) {
        console.log(JSON.stringify({ ok, auth, checks }, null, 2));
      } else {
        const icon: Record<CheckStatus, string> = { ok: '✓', warn: '⚠️', fail: '✗' };
        checks.forEach((check) => console.log(`${icon[check.status]} ${check.name}: ${check.detail}`));
        if (!opts.online) console.log('\n加 --online 可检查网络、搜索限流和登录是否仍然有效。');
      }
      if (!ok) process.exitCode = 1;
    }));
}
