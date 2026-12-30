import { Command } from 'commander';
import {
  asBrowserName,
  clearAuthCache,
  ensureAuth,
  loginFromCookieFile,
  loginFromCookieStdin,
  loginWithBrowser,
  type BrowserName
} from '../auth/index.js';
import { CliArgumentError, withErrorHandler } from '../utils/error.js';
import { parsePositiveIntAtMost } from '../utils/parsing.js';
import { withSpinner } from '../ui/spinner.js';

function parseBrowserName(value: string | undefined): BrowserName | undefined {
  if (value === undefined) return undefined;
  const browser = asBrowserName(value.trim().toLowerCase());
  if (!browser) throw new CliArgumentError('--browser 支持 chrome、edge、firefox，macOS 还支持 safari、dia');
  return browser;
}

async function login(opts: { cookieFile?: string; cookieStdin?: boolean; browser?: string; profile?: string; open?: boolean; cookieTimeout?: string }) {
  const { cookieFile, cookieStdin, browser, profile, open, cookieTimeout } = opts;
  if (cookieFile !== undefined && !cookieFile.trim()) throw new CliArgumentError('Cookie 文件路径不能为空');
  if (cookieStdin && cookieFile) throw new CliArgumentError('--cookie-stdin 与 --cookie-file 不能同时使用');
  if (cookieStdin || cookieFile) {
    if (browser !== undefined || profile !== undefined || open || cookieTimeout !== undefined) {
      throw new CliArgumentError('手动 Cookie 导入不能与 --browser、--profile、--open 或 --cookie-timeout 同时使用');
    }
    return cookieFile ? loginFromCookieFile(cookieFile.trim()) : loginFromCookieStdin();
  }
  return loginWithBrowser({
    browser: parseBrowserName(browser), profile: profile?.trim(), open: Boolean(open),
    cookieTimeoutMs: parsePositiveIntAtMost(cookieTimeout, '--cookie-timeout', 60, 300) * 1000
  });
}

export function registerAuthCommands(program: Command): void {
  program
    .command('login')
    .helpGroup('账号:')
    .description('登录：读取浏览器里已登录的豆瓣，或导入 Cookie')
    .option('--browser <browser>', '默认跟随系统；可选 chrome、edge、firefox，macOS 还支持 safari、dia')
    .option('--profile <profile>', '指定浏览器配置目录（需配合 --browser）')
    .option('--cookie-timeout <seconds>', '浏览器 Cookie/钥匙串读取超时（1-300 秒）')
    .option('--open', '先打开登录页（也可输入 o，不能与 --profile 同用）')
    .addHelpText('after', '\nmacOS 的 Chrome、Edge、Dia 默认配置会先检查是否有登录记录。没有记录时等待保存，超时不请求钥匙串授权。')
    .option('--cookie-stdin', '从非交互式标准输入读取单行 Cookie 请求头')
    .option('--cookie-file <path>', '从 Netscape cookies.txt 文件读取 Cookie')
    .option('--json', '以 JSON 输出')
    .action(withErrorHandler({
      command: 'login',
      suggestion: '请核对浏览器和账号；可用 --browser 指定其他浏览器'
    }, async (opts) => {
      const { source, accountId, accountName, updatedAt } = await login(opts);
      if (opts.json) return console.log(JSON.stringify({ source, accountId, accountName, updatedAt }, null, 2));
      console.log('\n✅ 登录成功，已保存登录态');
      console.log(`来源: ${source}`);
      console.log(`账号: ${accountName} (${accountId})`);
      console.log(`更新时间: ${updatedAt}`);
    }));

  program
    .command('whoami')
    .helpGroup('账号:')
    .description('当前登录的账号 [需登录]')
    .option('--json', '以 JSON 输出')
    .action(withErrorHandler({
      command: 'whoami',
      suggestion: '可尝试：douban login 后再运行 douban whoami'
    }, async (opts) => {
      const { accountId: id, accountName: name, source, updatedAt } = await withSpinner('正在检查登录状态...', ensureAuth, !opts.json);
      const url = `https://www.douban.com/people/${id}/`;
      if (opts.json) return console.log(JSON.stringify({ id, name, url, source, updatedAt }, null, 2));
      console.log('\n👤 当前登录用户');
      console.log(`ID: ${id}`);
      console.log(`昵称: ${name}`);
      console.log(`主页: ${url}`);
      console.log(`登录态来源: ${source}`);
    }));

  program
    .command('logout')
    .helpGroup('账号:')
    .description('清除本地保存的登录态')
    .option('--json', '以 JSON 输出')
    .action(withErrorHandler({
      command: 'logout',
      suggestion: '可尝试：douban logout'
    }, async (opts) => {
      clearAuthCache();
      console.log(opts.json ? JSON.stringify({ ok: true }, null, 2) : '✅ 本地登录态已清除。');
    }));
}
