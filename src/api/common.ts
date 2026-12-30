import { HttpClient, type HtmlPage } from './http/client.js';
import { HttpRequestError, ResponseSchemaError } from './http/errors.js';

export { HttpClient, type HtmlPage } from './http/client.js';
export { HttpRequestError, ResponseSchemaError } from './http/errors.js';

export const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
export const BASE = 'https://movie.douban.com';
export const BOOK_BASE = 'https://book.douban.com';
export const FETCH_TIMEOUT_MS = 30000;
export const PAGE_DELAY_MS = 1000;

const httpClient = new HttpClient({
  defaultHeaders: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
  timeoutMs: FETCH_TIMEOUT_MS
});

/** Options for reads that work anonymously but are throttled far less with a session. */
export interface SessionReadOptions {
  /** Cookie header of an explicitly supplied local session. */
  cookies?: string;
  /** Receives human-readable notes about degraded or partial results. */
  warnings?: string[];
}

function sessionHeaders(cookies: string | undefined): Record<string, string> {
  const header = cookies?.trim();
  return header ? { Cookie: header } : {};
}

export interface PartialRead {
  partial?: true;
  warnings?: string[];
}

/** Keep successful JSON shapes stable; only annotate a degraded result. */
export function partialRead(warnings: string[]): PartialRead {
  return warnings.length ? { partial: true, warnings } : {};
}

export function readWarning(source: string, error: unknown): string {
  if (error instanceof HttpRequestError) {
    if (error.code === 'CHALLENGE') return `${source}：豆瓣要求安全验证，请稍后再试`;
    if (error.status === 429) return `${source}：豆瓣暂时限制了请求，请稍后再试`;
  }
  return `${source}：${error instanceof Error ? error.message : String(error)}`;
}

export const STALE_SESSION_WARNING = '本地登录已失效，已改用匿名请求；运行 douban login 重新登录';

/**
 * Run a read with the optional session. If Douban rejects the session, drop it
 * for the rest of the call and retry anonymously once.
 */
export async function withOptionalSession<T>(
  options: SessionReadOptions,
  read: (headers: Record<string, string>) => Promise<T>
): Promise<T> {
  if (!options.cookies?.trim()) return read({});
  try {
    return await read(sessionHeaders(options.cookies));
  } catch (error) {
    if (!(error instanceof HttpRequestError && error.code === 'AUTH_REQUIRED')) throw error;
    options.cookies = undefined;
    if (!options.warnings?.includes(STALE_SESSION_WARNING)) options.warnings?.push(STALE_SESSION_WARNING);
    return read({});
  }
}

export async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  return httpClient.getJson<T>(url, headers);
}

/** Validate the envelope here; callers still have to narrow each field. */
export async function fetchObject(url: string, headers: Record<string, string> = {}) {
  const data = await fetchJson<unknown>(url, headers);
  if (!isRecord(data)) throw new ResponseSchemaError('接口未返回有效对象', url);
  return data;
}

export async function fetchHtml(url: string, headers: Record<string, string> = {}): Promise<string> {
  return httpClient.getHtml(url, headers);
}

export async function fetchHtmlPage(url: string, headers: Record<string, string> = {}): Promise<HtmlPage> {
  return httpClient.getHtmlPage(url, headers);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function decodeHtml(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function stripTags(text: string): string {
  return text
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
}

function plainText(text: string): string {
  // Douban titles sometimes carry invisible direction marks that break table alignment.
  return decodeHtml(stripTags(text)).replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '');
}

export function cleanText(text: unknown): string {
  return typeof text === 'string' ? plainText(text).replace(/\s+/g, ' ').trim() : '';
}

export function cleanParagraphs(text: unknown): string {
  if (typeof text !== 'string') return '';
  return plainText(text.replace(/<br\s*\/?>|<\/p>/gi, '\n')).split(/\r\n?|\n/)
    .map(line => line.replace(/\s+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function normalizeTitle(title: unknown, kind?: string): string {
  // Parentheses on book titles often identify an edition or volume.
  const text = cleanText(title);
  return kind === 'book' ? text : text.replace(/\s*\([^)]*\)\s*$/, '').trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractNumericId(url: string, kind: 'subject' | 'celebrity' | 'doulist' | 'personage'): string {
  const regex = new RegExp(`/${kind}/(\\d+)/`);
  const match = url.match(regex);
  return match ? match[1] : '';
}

export function extractField(infoHtml: string, label: string): string {
  const pattern = new RegExp(
    `<span[^>]*class="pl"[^>]*>\\s*${escapeRegExp(label)}\\s*[:：]?\\s*<\\/span>\\s*:?\\s*([\\s\\S]*?)(?:<br\\/?\\s*>|<\\/span>\\s*<br\\/?\\s*>)`,
    'i'
  );
  const match = infoHtml.match(pattern);
  return match ? cleanText(match[1]).replace(/^:/, '').trim() : '';
}

