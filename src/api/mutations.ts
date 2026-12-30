import { BASE, BOOK_BASE, FETCH_TIMEOUT_MS, UA, HttpRequestError, fetchHtml, isRecord } from './common.js';
import { isChallengeHtml, isLoginHtml } from './http/client.js';
import { debug } from '../utils/debug.js';
import { formEncode } from '../utils/parsing.js';

type JsonObject = Record<string, unknown>;

interface MutationEndpoint {
  url: string;
  referer: string;
  decode: (payload: JsonObject) => JsonObject;
}

class MutationHttpError extends Error {
  readonly code = 'HTTP_STATUS';

  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'MutationHttpError';
  }
}

export interface ReviewCreateResult {
  id: string;
  url: string;
}

export type SubjectActionKind = 'movie' | 'book';
export type SubjectInterest = 'collect' | 'wish' | 'do' | 'none';

export interface SubjectActionDescriptor {
  kind: SubjectActionKind;
  baseUrl: string;
}

export const SUBJECT_ACTIONS: Record<SubjectActionKind, SubjectActionDescriptor> = {
  movie: { kind: 'movie', baseUrl: BASE },
  book: { kind: 'book', baseUrl: BOOK_BASE }
};

interface ResolveCkOptions {
  forceRefresh?: boolean;
  subjectBaseUrl?: string;
}

interface CkCacheEntry {
  value: string;
  expiresAt: number;
}

const CK_CACHE_TTL_MS = 30 * 60 * 1000;
const ALLOWED_MUTATION_HOSTS = new Set([
  'www.douban.com',
  'movie.douban.com',
  'book.douban.com'
]);
const ckCache = new Map<string, CkCacheEntry>();
const CK_ERROR_PATTERNS: RegExp[] = [
  /\bck\b/i,
  /invalid\s*token/i,
  /token\s*invalid/i,
  /token\s*expired/i,
  /ck\s*expired/i,
  /ck[^\n]{0,20}(?:无效|过期)/i,
  /(?:无效|过期)[^\n]{0,20}ck/i,
  /请先登录/i,
  /更新[^\n]{0,20}登录状态/i
];

/** A login or verification page is not an expired form token. Never replay that POST. */
async function mutationText(res: Response): Promise<string> {
  const { status, url } = res;
  if (status === 429) throw new MutationHttpError('HTTP 429', status);
  const location = res.headers.get('location') ?? '';
  const text = (await res.text()).trim();
  if (/sec\.douban\.com/i.test(location) || isChallengeHtml(text)) {
    throw new HttpRequestError('豆瓣要求安全验证，已停止提交', { code: 'CHALLENGE', status, url });
  }
  if (/accounts\.douban\.com|passport\/login/i.test(location) || isLoginHtml(text)) {
    throw new HttpRequestError('豆瓣要求重新登录，已停止提交', { code: 'AUTH_REQUIRED', status, url });
  }
  return text;
}

async function readMutationResponse(res: Response): Promise<JsonObject> {
  const text = await mutationText(res);
  if (res.status >= 300 && res.status < 400) {
    throw new HttpRequestError('提交请求被重定向，请核对结果', { code: 'REDIRECT', status: res.status, url: res.url });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Error pages and empty responses still carry a meaningful HTTP status.
  }
  if (!res.ok) {
    const fallback = text && !text.startsWith('<') ? `HTTP ${res.status}: ${text.slice(0, 120)}` : `HTTP ${res.status}`;
    throw new MutationHttpError(isRecord(parsed) ? responseMessage(parsed, fallback) : fallback, res.status);
  }
  if (!text) throw new Error('豆瓣接口返回空响应');
  if (!isRecord(parsed)) throw new Error('豆瓣接口返回非 JSON 对象');
  return parsed;
}

function responseMessage(payload: JsonObject, fallback: string): string {
  if (typeof payload.msg === 'string' && payload.msg.trim()) return payload.msg.trim();
  if (typeof payload.error === 'string' && payload.error.trim()) return payload.error.trim();
  return fallback;
}

function assertNoMutationFailure(payload: JsonObject): void {
  if ('r' in payload && (typeof payload.r !== 'number' || payload.r !== 0)) {
    throw new Error(responseMessage(payload, `豆瓣接口错误 code=${String(payload.code || 'unknown')}`));
  }
  if (typeof payload.error === 'string' && payload.error.trim()) {
    throw new Error(payload.error.trim());
  }
  if (payload.error) {
    throw new Error(responseMessage(payload, '豆瓣接口返回错误状态'));
  }
  if (payload.ok === false || payload.success === false) {
    throw new Error(responseMessage(payload, '豆瓣接口返回失败状态'));
  }
  if (typeof payload.status === 'string') {
    const status = payload.status.trim().toLowerCase();
    if (status === 'fail' || status === 'failed' || status === 'error') {
      throw new Error(responseMessage(payload, `豆瓣接口错误 status=${payload.status}`));
    }
  }
}

export function decodeExplicitMutation(payload: JsonObject): JsonObject {
  assertNoMutationFailure(payload);

  if (payload.r === 0 || payload.ok === true || payload.success === true) {
    return payload;
  }
  if (typeof payload.status === 'string') {
    const status = payload.status.trim().toLowerCase();
    if (status === 'ok' || status === 'success') return payload;
  }

  throw new Error('豆瓣接口缺少明确的成功状态');
}

function decodeRZeroMutation(payload: JsonObject): JsonObject {
  assertNoMutationFailure(payload);
  if (payload.r !== 0) {
    throw new Error('豆瓣接口缺少明确的 r=0 成功状态');
  }
  return payload;
}

function validateMutationUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:' || !ALLOWED_MUTATION_HOSTS.has(url.hostname) || (url.port && url.port !== '443')) {
    throw new Error(`拒绝向非受信任地址发送登录态: ${url.origin}`);
  }
  return url;
}

async function postForm(
  endpoint: MutationEndpoint,
  data: Record<string, string | undefined>,
  cookies: string
): Promise<JsonObject> {
  const url = validateMutationUrl(endpoint.url);
  const referer = validateMutationUrl(endpoint.referer);
  if (url.origin !== referer.origin) {
    throw new Error(`请求来源与目标域不一致: ${referer.origin} -> ${url.origin}`);
  }

  const res = await fetch(url, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'User-Agent': UA,
      Cookie: cookies,
      Referer: referer.toString(),
      Origin: url.origin,
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
    },
    body: formEncode(data),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });

  return endpoint.decode(await readMutationResponse(res));
}

function isUnsupportedEndpointError(error: unknown): boolean {
  return error instanceof MutationHttpError && [404, 405, 410, 501].includes(error.status);
}

function extractCookieValue(cookieHeader: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`);
  const match = cookieHeader.match(pattern);
  if (!match?.[1]) return undefined;
  return match[1].replace(/^"|"$/g, '').trim() || undefined;
}

function ckCacheKey(cookies: string): string {
  const dbcl2 = extractCookieValue(cookies, 'dbcl2');
  if (dbcl2) return `dbcl2:${dbcl2}`;
  return `cookie:${cookies}`;
}

function getCachedCk(cookies: string): string | null {
  const key = ckCacheKey(cookies);
  const entry = ckCache.get(key);
  if (!entry) return null;

  if (entry.expiresAt <= Date.now()) {
    ckCache.delete(key);
    return null;
  }

  return entry.value;
}

function cacheCk(cookies: string, ck: string): void {
  const value = ck.trim();
  if (!value) return;

  ckCache.set(ckCacheKey(cookies), {
    value,
    expiresAt: Date.now() + CK_CACHE_TTL_MS
  });
}

function isCkRelatedError(error: unknown): boolean {
  if (error instanceof HttpRequestError) return false;
  if (error instanceof MutationHttpError && (error.status === 429 || error.status >= 500)) return false;
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.trim();
  return CK_ERROR_PATTERNS.some((pattern) => pattern.test(normalized));
}

async function withCkRetry<T>(
  cookies: string,
  existingCk: string | undefined,
  subjectId: string | undefined,
  action: (ck: string) => Promise<T>,
  subjectBaseUrl = BASE
): Promise<T> {
  const ck = await resolveCk(cookies, existingCk, subjectId, { subjectBaseUrl });

  try {
    return await action(ck);
  } catch (error) {
    if (!isCkRelatedError(error)) throw error;

    ckCache.delete(ckCacheKey(cookies));
    const refreshedCk = await resolveCk(cookies, undefined, subjectId, {
      forceRefresh: true,
      subjectBaseUrl
    });
    return action(refreshedCk);
  }
}

function extractCkFromHtml(html: string): string {
  const input = html.match(/name=["']ck["']\s+value=["']([^"']+)["']/i);
  if (input?.[1]) return input[1];

  const dataAttr = html.match(/data-ck=["']([^"']+)["']/i);
  if (dataAttr?.[1]) return dataAttr[1];

  const inScript = html.match(/[?&]ck=([A-Za-z0-9]+)/);
  if (inScript?.[1]) return inScript[1];

  throw new Error('无法解析 ck token，请重新登录后重试');
}

async function resolveCk(
  cookies: string,
  existingCk?: string,
  subjectId?: string,
  options: ResolveCkOptions = {}
): Promise<string> {
  if (!options.forceRefresh) {
    const cached = getCachedCk(cookies);
    if (cached) return cached;
    const provided = existingCk?.trim() || extractCookieValue(cookies, 'ck');
    if (provided) {
      cacheCk(cookies, provided);
      return provided;
    }
  }

  const referer = subjectId ? options.subjectBaseUrl || BASE : 'https://www.douban.com/';
  validateMutationUrl(referer);
  const url = subjectId ? `${referer}/subject/${subjectId}/` : referer;
  const ck = extractCkFromHtml(await fetchHtml(url, { Referer: referer, Cookie: cookies }));
  cacheCk(cookies, ck);
  return ck;
}

function validateSubjectId(subjectId: string): string {
  const id = subjectId.trim();
  if (!/^\d+$/.test(id)) throw new Error('条目 ID 必须是纯数字');
  return id;
}

/**
 * Post a complete interest form. Douban replaces every field of the record, so
 * callers must start from the current form (see api/record.ts).
 */
export async function submitSubjectInterestForm(
  descriptor: SubjectActionDescriptor,
  subjectId: string,
  fields: Record<string, string | undefined>,
  cookies: string,
  existingCk?: string
): Promise<void> {
  const id = validateSubjectId(subjectId);
  const origin = validateMutationUrl(descriptor.baseUrl).origin;
  await withCkRetry(cookies, existingCk, id, async ck => {
    await postForm({
      url: `${origin}/j/subject/${id}/interest`,
      referer: `${origin}/subject/${id}/`,
      decode: decodeRZeroMutation
    }, { ...fields, ck }, cookies);
  }, origin);
}

/**
 * Remove a record through the subject page's 删除 form. The JSON
 * `removeinterest` endpoint and `interest=none` leave book records in place.
 * The form answers with a redirect, so callers confirm by reading back.
 */
export async function removeSubjectInterest(
  descriptor: SubjectActionDescriptor,
  subjectId: string,
  cookies: string,
  existingCk?: string
): Promise<void> {
  const id = validateSubjectId(subjectId);
  const origin = validateMutationUrl(descriptor.baseUrl).origin;

  await withCkRetry(cookies, existingCk, id, async (ck) => {
    const response = await fetch(`${origin}/subject/${id}/remove`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'User-Agent': UA,
        Cookie: cookies,
        Referer: `${origin}/subject/${id}/`,
        Origin: origin,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
      },
      body: formEncode({ ck }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    await mutationText(response);
    const redirected = response.status >= 300 && response.status < 400;
    if (!response.ok && !redirected) {
      throw new MutationHttpError(`删除收藏失败：HTTP ${response.status}`, response.status);
    }
  }, descriptor.baseUrl);
}

export async function createReview(
  movieId: string,
  title: string,
  content: string,
  cookies: string,
  existingCk?: string
): Promise<ReviewCreateResult> {
  const id = movieId.trim();
  if (!/^\d+$/.test(id)) throw new Error('电影 ID 必须是纯数字');
  if (!title.trim()) throw new Error('长评标题不能为空');
  if (!content.trim()) throw new Error('长评内容不能为空');

  return withCkRetry(cookies, existingCk, id, async (ck) => {
    const result = await postForm(
      {
        url: `${BASE}/j/review/create`,
        referer: `${BASE}/subject/${id}/`,
        decode: decodeExplicitMutation
      },
      {
        ck,
        subject_id: id,
        title: title.trim(),
        review: content.trim()
      },
      cookies
    );

    const reviewId = String(result.id || '').trim();
    if (!/^\d+$/.test(reviewId)) {
      throw new Error('豆瓣接口未返回有效的长评 ID，无法确认发布成功');
    }
    return {
      id: reviewId,
      url: `${BASE}/review/${reviewId}/`
    };
  });
}

async function changeContact(action: 'follow' | 'unfollow', userId: string, cookies: string, existingCk?: string) {
  const id = userId.trim();
  if (!id) throw new Error('用户 ID 不能为空');
  const endpoint = (path: string) => ({
    url: `https://www.douban.com/j/contact/${path}`,
    referer: 'https://www.douban.com/',
    decode: decodeExplicitMutation
  });
  await withCkRetry(cookies, existingCk, undefined, async ck => {
    try {
      await postForm(endpoint(`${action}/${encodeURIComponent(id)}`), { ck }, cookies);
    } catch (error) {
      if (isCkRelatedError(error) || !isUnsupportedEndpointError(error)) throw error;
      const fallback = action === 'follow' ? 'add' : 'remove';
      debug('mutations', `${action} endpoint unsupported; using ${fallback} fallback`);
      await postForm(endpoint(fallback), { ck, people_id: id }, cookies);
    }
  });
}

export function followUser(userId: string, cookies: string, existingCk?: string) {
  return changeContact('follow', userId, cookies, existingCk);
}

export function unfollowUser(userId: string, cookies: string, existingCk?: string) {
  return changeContact('unfollow', userId, cookies, existingCk);
}
