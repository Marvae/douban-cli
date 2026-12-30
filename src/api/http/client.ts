import { setTimeout as sleep } from 'node:timers/promises';
import { HttpRequestError, type HttpErrorCode } from './errors.js';

export interface HttpClientOptions {
  defaultHeaders?: Record<string, string>;
  timeoutMs?: number;
  maxAttempts?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (delayMs: number) => Promise<void>;
  random?: () => number;
}

export interface HtmlPage {
  html: string;
  url: string;
  status: number;
}

const RETRYABLE_STATUS = new Set([408, 500, 502, 503, 504]);
const contentTypes = {
  json: /(?:^|\s|;)application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i,
  html: /(?:text\/html|application\/xhtml\+xml|text\/plain)/i
};

function responseSnippet(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 240);
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

export function isChallengeHtml(html: string): boolean {
  return (/name="sec"/i.test(html) && /id="sec"/i.test(html))
    || /sec\.douban\.com/i.test(html)
    || html.includes('检测到有异常请求')
    || html.includes('访问豆瓣的方式有点异常')
    || (html.includes('载入中') && /验证码|安全验证|机器人/.test(html));
}

export function isLoginHtml(html: string): boolean {
  return /<title[^>]*>\s*(?:登录豆瓣|豆瓣登录)[\s\S]*?<\/title>/i.test(html)
    || (/accounts\.douban\.com\/passport\/login/i.test(html) && /(?:form_email|form_password|account-form)/i.test(html));
}

function validateRedirect(url: string, responseUrl: string): URL | undefined {
  if (!responseUrl) return;
  const source = URL.parse(url);
  const target = URL.parse(responseUrl);
  const invalid = (message: string) => new HttpRequestError(`${message} for ${url}`, { code: 'REDIRECT', url });
  if (!source || !target) throw invalid('Invalid redirect target');
  if (target.protocol !== 'https:') throw invalid('Refused non-HTTPS redirect');
  const douban = /(^|\.)douban\.com$/;
  if (douban.test(source.hostname) && !douban.test(target.hostname)) throw invalid('Refused redirect outside douban.com');
  return target;
}

export class HttpClient {
  private readonly maxAttempts: number;
  private readonly baseDelay: number;
  private readonly maxDelay: number;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(private readonly options: HttpClientOptions = {}) {
    this.maxAttempts = Math.max(1, Math.trunc(options.maxAttempts ?? 3));
    this.baseDelay = Math.max(0, options.baseRetryDelayMs ?? 150);
    this.maxDelay = Math.max(this.baseDelay, options.maxRetryDelayMs ?? 10000);
    this.wait = options.sleep ?? sleep;
  }

  async getJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
    const { text } = await this.getText(url, headers, 'json');
    try {
      return JSON.parse(text) as T;
    } catch (cause) {
      throw new HttpRequestError(`Invalid JSON response from ${url}`, {
        code: 'INVALID_JSON', url, responseSnippet: responseSnippet(text), cause
      });
    }
  }

  async getHtml(url: string, headers: Record<string, string> = {}): Promise<string> {
    return (await this.getText(url, headers, 'html')).text;
  }

  async getHtmlPage(url: string, headers: Record<string, string> = {}): Promise<HtmlPage> {
    const { text, url: finalUrl, status } = await this.getText(url, headers, 'html');
    return { html: text, url: finalUrl, status };
  }

  private backoff(attempt: number): number {
    const jitter = 0.75 + (this.options.random ?? Math.random)() * 0.5;
    return Math.min(Math.round(this.baseDelay * 2 ** (attempt - 1) * jitter), this.maxDelay);
  }

  private async getText(url: string, headers: Record<string, string>, kind: keyof typeof contentTypes) {
    const { fetchImpl = fetch, timeoutMs = 30000, defaultHeaders } = this.options;
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      let text: string;
      try {
        response = await fetchImpl(url, {
          method: 'GET', headers: { ...defaultHeaders, ...headers }, redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs)
        });
        text = await response.text();
      } catch (cause) {
        if (cause instanceof HttpRequestError) throw cause;
        if (attempt < this.maxAttempts) {
          await this.wait(this.backoff(attempt));
          continue;
        }
        throw new HttpRequestError(`Network request failed for ${url}`, {
          code: 'NETWORK', url, attempts: attempt, retryable: true, cause
        });
      }

      const { status } = response;
      const failure = (code: HttpErrorCode, message: string, retryable = false) => new HttpRequestError(message, {
        code, url, status, attempts: attempt, retryable, responseSnippet: responseSnippet(text)
      });
      const target = validateRedirect(url, response.url);
      if (isChallengeHtml(text)) throw failure('CHALLENGE', `Anti-bot challenge returned for ${url}`);
      if ((target?.hostname === 'accounts.douban.com' && target.pathname.includes('/passport/login')) || isLoginHtml(text)) {
        // A login page on a throttled request must not trigger an anonymous retry.
        if (status === 429) throw failure('HTTP_STATUS', `HTTP 429 for ${url}`);
        throw failure('AUTH_REQUIRED', `Authentication is required for ${url}`);
      }

      if (!response.ok) {
        const delay = parseRetryAfter(response.headers.get('retry-after'));
        // Never guess a cooldown for a rate limit or shorten a server-requested wait.
        const retryable = RETRYABLE_STATUS.has(status) || (status === 429 && delay !== null && delay > 0);
        if (retryable && attempt < this.maxAttempts && (delay === null || delay <= this.maxDelay)) {
          await this.wait(delay ?? this.backoff(attempt));
          continue;
        }
        throw failure('HTTP_STATUS', `HTTP ${status} for ${url}`, retryable);
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentTypes[kind].test(contentType)) {
        throw failure('CONTENT_TYPE', `Unexpected content-type "${contentType || 'missing'}" for ${url}`);
      }
      return { text, url: response.url || url, status };
    }
  }
}
