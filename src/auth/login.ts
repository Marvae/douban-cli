// Login through a browser or from pasted cookies.
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { stdin as input } from 'node:process';
import { HttpRequestError } from '../api/http/errors.js';
import { CliArgumentError } from '../utils/error.js';
import { ask } from '../ui/prompt.js';
import { withSpinner } from '../ui/spinner.js';
import {
  type BrowserName,
  type LoginOptions,
  type BrowserCookieReader,
  normalizeBrowserSource,
  sourceLabel,
  validateLoginOptions,
  extractFromBrowsers,
  storedDoubanLoginStamp
} from './browser-cookies.js';
import { detectDefaultBrowser, openLoginPage } from './browser-open.js';
import { saveAuthCache } from './cache.js';
import {
  type VerifiedAuthSession,
  type ParsedAuthCookies,
  MAX_COOKIE_FILE_BYTES,
  MAX_COOKIE_STDIN_BYTES,
  parseCookieHeader,
  parseNetscapeCookies,
  createSession
} from './cookies.js';
import { selectVerifiedSession } from './session.js';

export type CookieInputStream = AsyncIterable<Buffer | string> & {
  isTTY?: boolean;
};
function decodeCookieInput(contents: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(contents);
  } catch (error) {
    throw new CliArgumentError('Cookie 输入必须是 UTF-8 文本', { cause: error });
  }
}
async function readCookieStdin(stream: CookieInputStream): Promise<Buffer> {
  if (stream.isTTY === true) {
    throw new CliArgumentError('--cookie-stdin 只接受管道或重定向输入；请勿把 Cookie 放在命令行参数或环境变量中');
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(chunk, 'utf8');
      totalBytes += buffer.length;
      if (totalBytes > MAX_COOKIE_STDIN_BYTES) {
        buffer.fill(0);
        throw new CliArgumentError(`Cookie 标准输入不能超过 ${MAX_COOKIE_STDIN_BYTES / 1024} KiB`);
      }
      chunks.push(buffer);
    }

    if (totalBytes === 0) throw new CliArgumentError('Cookie 标准输入为空');
    return Buffer.concat(chunks, totalBytes);
  } finally {
    for (const chunk of chunks) chunk.fill(0);
  }
}
function readCookieFile(filePath: string): Buffer {
  const selectedPath = filePath.trim();
  if (!selectedPath) throw new CliArgumentError('Cookie 文件路径不能为空');

  const resolvedPath = path.resolve(selectedPath);
  let stat;
  try {
    stat = lstatSync(resolvedPath);
  } catch (error) {
    throw new CliArgumentError('无法读取 Cookie 文件', { cause: error });
  }

  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new CliArgumentError('Cookie 文件必须是普通文件，不能是符号链接');
  }
  if (stat.size === 0) throw new CliArgumentError('Cookie 文件为空');
  if (stat.size > MAX_COOKIE_FILE_BYTES) {
    throw new CliArgumentError(`Cookie 文件不能超过 ${MAX_COOKIE_FILE_BYTES / 1024} KiB`);
  }

  try {
    return readFileSync(resolvedPath);
  } catch (error) {
    throw new CliArgumentError('无法读取 Cookie 文件', { cause: error });
  }
}
async function verifyAndSaveManualCookies(
  parsed: ParsedAuthCookies,
  source: 'Manual stdin' | 'Manual file'
): Promise<VerifiedAuthSession> {
  const selected = await selectVerifiedSession([
    createSession(parsed.dbcl2, parsed.ck, source)
  ]);
  saveAuthCache(selected);
  return selected;
}
export async function loginFromCookieStdin(
  stream: CookieInputStream = input as CookieInputStream
): Promise<VerifiedAuthSession> {
  const contents = await readCookieStdin(stream);
  try {
    const parsed = parseCookieHeader(decodeCookieInput(contents));
    if (!parsed) {
      throw new CliArgumentError('Cookie 标准输入无效或缺少 dbcl2；请传入单行 Cookie 请求头');
    }
    return await verifyAndSaveManualCookies(parsed, 'Manual stdin');
  } finally {
    contents.fill(0);
  }
}
export async function loginFromCookieFile(filePath: string): Promise<VerifiedAuthSession> {
  const contents = readCookieFile(filePath);
  try {
    const parsed = parseNetscapeCookies(decodeCookieInput(contents));
    if (!parsed) {
      throw new CliArgumentError('Cookie 文件无效或缺少有效的豆瓣 dbcl2；仅支持 Netscape cookies.txt');
    }
    return await verifyAndSaveManualCookies(parsed, 'Manual file');
  } finally {
    contents.fill(0);
  }
}
export function assertInteractiveLogin(isTTY: boolean | undefined): void {
  if (isTTY !== true) {
    throw new Error('douban login 需要交互式终端；请在终端中直接运行，不要通过管道、CI 或后台输入启动');
  }
}
type BrowserTarget = LoginOptions & { browser: BrowserName };
/** Chromium saves new cookies to disk in batches, up to about 30 seconds after a login. */
const SAVE_WAIT_MS = 35_000;
const SAVE_POLL_MS = 1_000;

/** Decide whether to open the login page before the single permission-sensitive read. */
async function confirmBrowserLogin(target: BrowserTarget, saved: string | null | undefined): Promise<void> {
  const { browser, profile } = target;
  const source = sourceLabel(browser, profile);
  const keychain = process.platform === 'darwin' && browser !== 'safari' && browser !== 'firefox'
    ? `macOS 可能弹出 ${normalizeBrowserSource(browser)} 钥匙串授权。` : '';
  if (!target.open) {
    const status = saved === null ? `${source} 尚未保存豆瓣登录。`
      : saved ? `${source} 已有豆瓣登录记录，有效性待验证。` : `无法预先确认 ${source} 的网页登录状态。`;
    const choice = profile ? '' : '未登录输入 o 打开登录页，';
    const action = saved === null ? '等待保存后再读取' : '读取';
    const answer = await ask(`${status}${keychain}\n${choice}已登录按回车${action} Cookie 并验证，其他输入取消：`);
    if (!answer) return;
    if (profile || answer.toLowerCase() !== 'o') throw new Error('已取消登录');
  }
  openLoginPage(target);
  const answer = await ask(`已在 ${source} 中打开豆瓣登录页。${keychain}请确认账号，登录完成后按回车读取 Cookie，其他输入取消：`);
  if (answer) throw new Error('已取消登录');
}
export async function loginFromBrowserCookies(
  options: LoginOptions = {},
  reader?: BrowserCookieReader
): Promise<VerifiedAuthSession> {
  const { sessions, problems } = await extractFromBrowsers(options, reader);
  if (sessions.length === 0) {
    if (problems.length > 0) throw new Error(problems.join('；'));
    const source = options.browser ? sourceLabel(options.browser, options.profile) : '浏览器';
    throw new Error(`未找到可验证的豆瓣登录态：未从 ${source} 读到登录信息。若网页已登录，无需重复登录或授权`);
  }
  const selected = await selectVerifiedSession(sessions);
  saveAuthCache(selected);
  return selected;
}
/** Only wait when the browser can report a pending save without Keychain access. */
async function waitForSave(target: BrowserTarget): Promise<boolean> {
  const source = sourceLabel(target.browser, target.profile);
  const deadline = Date.now() + SAVE_WAIT_MS;
  return withSpinner(`正在等待 ${source} 保存登录（最多 ${SAVE_WAIT_MS / 1000} 秒）...`, async () => {
    for (;;) {
      const saved = await storedDoubanLoginStamp(target.browser, target.profile);
      if (saved) return true;
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, SAVE_POLL_MS));
    }
  });
}
export async function loginWithBrowser(options: LoginOptions = {}): Promise<VerifiedAuthSession> {
  validateLoginOptions(options);
  assertInteractiveLogin(input.isTTY);

  const browser = options.browser ?? detectDefaultBrowser();
  const target = { ...options, browser };
  const saved = options.open ? undefined : await storedDoubanLoginStamp(browser, options.profile);
  await confirmBrowserLogin(target, saved);
  const source = sourceLabel(browser, options.profile);
  // Once we know the store was empty, require positive evidence of a save.
  // A transient read failure during the wait must not trigger authorization.
  const pending = saved === null || await storedDoubanLoginStamp(browser, options.profile) === null;
  if (pending && !await waitForSave(target)) {
    throw new Error(`${source} 尚未保存豆瓣登录信息，未请求钥匙串授权`);
  }
  // A single provider call can already trigger multiple system prompts. Never
  // reopen the page or request another read when this one returns nothing.
  try {
    return await loginFromBrowserCookies(target);
  } catch (error) {
    if (!(error instanceof HttpRequestError && error.code === 'AUTH_REQUIRED')) throw error;
    throw new Error(`豆瓣未接受 ${source} 的登录态，请在浏览器中检查账号`, { cause: error });
  }
}
