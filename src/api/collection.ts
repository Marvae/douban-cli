import { BOOK_BASE, BASE, cleanText, fetchHtml, HttpRequestError, PAGE_DELAY_MS, ResponseSchemaError, STALE_SESSION_WARNING } from './common.js';
import { sleep } from '../utils/timing.js';

export type CollectionKind = 'movie' | 'book';
export type CollectionStatus = 'collect' | 'wish' | 'do';

export interface UserCollectionItem {
  kind: CollectionKind;
  title: string;
  url: string;
  id: string;
  rating: number;
  date: string;
  comment: string;
  cover: string;
}

export interface UserCollectionPageOptions {
  kind: CollectionKind;
  userId: string;
  status: CollectionStatus;
  start?: number;
  count?: number;
  pageDelayMs?: number;
  /** Stop paging after crossing this ISO date in the newest-first feed. */
  stopBefore?: string;
  onProgress?: (fetched: number) => void;
}

export interface UserCollectionPage {
  items: UserCollectionItem[];
  total?: number;
  nextStart: number | null;
  partial: boolean;
  warnings: string[];
  /** A failed request stopped paging. Do not start the next status. */
  interrupted?: true;
}

const PAGE_SIZE = 15;
const MAX_COLLECTION_COUNT = 3000;

function attribute(name: string) {
  const pattern = new RegExp(`\\s${name}\\s*=["']([^"']*)["']`, 'i');
  return (tag: string) => cleanText(tag.match(pattern)?.[1]);
}

const className = attribute('class');
const href = attribute('href');
const linkTitle = attribute('title');
const imageAlt = attribute('alt');
const imageSources = ['data-origin', 'data-src', 'src'].map(attribute);

/** Find the matching close tag, accounting for nested divs and list items. */
function elementAt(html: string, start: number, tag: string): string | undefined {
  const tags = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi');
  tags.lastIndex = start;
  let depth = 0;
  let match;
  while ((match = tags.exec(html))) {
    if (match[0].startsWith('</')) {
      if (--depth === 0) return html.slice(start, tags.lastIndex);
    } else if (!/\/\s*>$/.test(match[0])) depth++;
    if (!depth) return;
  }
  return;
}

function* itemBlocks(html: string) {
  const tags = /<(li|div)\b[^>]*>/gi;
  let match;
  while ((match = tags.exec(html))) {
    if (!/(?:^| )(?:item|subject-item)(?: |$)/.test(className(match[0]))) continue;
    const block = elementAt(html, match.index, match[1]);
    if (!block) continue;
    tags.lastIndex = match.index + block.length;
    yield block;
  }
}

/** Cover and title often come from separate anchors. Don't borrow either from a related work. */
function parseSubject(block: string, base: URL) {
  let subject: { id: string; url: string } | undefined;
  let fallback = '';
  let title = '';
  let cover = '';
  for (const [, tag, body] of block.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi)) {
    const url = URL.parse(href(tag), base);
    if (!url || url.hostname !== base.hostname) continue;
    const id = url.pathname.match(/^\/subject\/(\d+)/)?.[1];
    if (!id || (subject && id !== subject.id)) continue;
    const image = body.match(/<img\b[^>]*>/i)?.[0] || '';
    if (!subject) {
      subject = { id, url: url.href };
      fallback = linkTitle(tag) || imageAlt(image);
    }
    title ||= cleanText(body.match(/<em\b[^>]*>([\s\S]*?)<\/em>/i)?.[1] || body);
    if (image && !cover) {
      for (const read of imageSources) {
        cover = read(image);
        if (cover) break;
      }
    }
    if (title && cover) break;
  }
  title ||= fallback;
  return subject && title ? { ...subject, title, cover } : undefined;
}

/** Index the relevant fields once. Book pages sometimes wrap an intro in a comment element. */
function parseFields(block: string) {
  const intros: string[] = [];
  const comments: Array<{ tag: string; html: string }> = [];
  const dates = new Map<string, string>();
  for (const match of block.matchAll(/<(span|p|div|li|blockquote)\b[^>]*>/gi)) {
    const classes = className(match[0]);
    if (!/(?:^| )(?:date|intro|comment)(?: |$)/.test(classes)) continue;
    const tag = match[1].toLowerCase();
    const html = elementAt(block, match.index, tag);
    if (!html) continue;
    const tokens = classes.split(' ');
    if (tokens.includes('intro') && tag !== 'blockquote') intros.push(html);
    if (tokens.includes('comment')) comments.push({ tag, html });
    if (tokens.includes('date') && !dates.get(tag)) dates.set(tag, cleanText(html));
  }
  const dateText = dates.get('span') || dates.get('div') || dates.get('p') || dates.get('li');
  const date = dateText?.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '';
  const introTexts = intros.map(cleanText);
  for (const tag of ['span', 'p', 'blockquote', 'div', 'li']) {
    for (const comment of comments) {
      if (comment.tag !== tag || intros.some(intro => comment.html.includes(intro))) continue;
      const text = cleanText(comment.html).replace(/\s*\(\d+\s*有用\)\s*$/, '');
      if (text && !introTexts.includes(text)) return { date, comment: text };
    }
  }
  return { date, comment: '' };
}

function parseCollectionNextStart(html: string, baseUrl: string): number | null {
  const next = html.match(/<span[^>]*class=["'][^"']*\bnext\b[^"']*["'][^>]*>[\s\S]*?<a[^>]*href=["']([^"']+)["']/i)
    || html.match(/<link[^>]*rel=["']next["'][^>]*href=["']([^"']+)["']/i);
  if (!next) return null;
  const url = URL.parse(next[1].replace(/&amp;/g, '&'), baseUrl);
  if (!url) return null;
  const start = Number(url.searchParams.get('start'));
  return Number.isInteger(start) && start >= 0 ? start : null;
}

function parseCollectionTotal(html: string) {
  const label = html.match(/<span[^>]*class=["'][^"']*\bsubject-num\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
  const text = cleanText(label?.[1]).replace(/[，,]/g, '');
  const total = Number(text.match(/\/\s*(\d+)/)?.[1]);
  const range = text.match(/(\d+)\s*-\s*(\d+)/);
  // Empty shelves can show "0-0 / 0", not a one-item inclusive range.
  const size = range && total !== 0 ? Math.max(0, Number(range[2]) - Number(range[1]) + 1) : undefined;
  return { total: Number.isInteger(total) ? total : undefined, expectedCount: Number.isInteger(size) ? size : undefined };
}

function parsePage(html: string, kind: CollectionKind, pageUrl: string) {
  const root = new URL('/', pageUrl);
  const items: UserCollectionItem[] = [];
  for (const block of itemBlocks(html)) {
    const subject = parseSubject(block, root);
    if (!subject) continue;
    const rating = Number(block.match(/rating(\d)-t/)?.[1] ?? 0);
    const { date, comment } = parseFields(block);
    items.push({ kind, id: subject.id, title: subject.title, url: subject.url, rating, date, comment, cover: subject.cover });
  }
  const { total, expectedCount } = parseCollectionTotal(html);
  if (!items.length && total !== 0 && !/还没有(?:看过|读过|想看|想读|在看|在读)|暂无记录|没有任何条目/.test(html)) {
    throw new ResponseSchemaError('用户收藏页面未解析出条目，且页面未声明为空', pageUrl);
  }
  return {
    items, total: items.length ? total : total ?? 0, expectedCount,
    nextStart: parseCollectionNextStart(html, pageUrl)
  };
}

async function loadUserCollectionPage(options: UserCollectionPageOptions, cookies?: string): Promise<UserCollectionPage> {
  const { kind, status, start = 0, count = PAGE_SIZE, pageDelayMs = PAGE_DELAY_MS } = options;
  const userId = options.userId.trim();
  if (!userId) throw new Error('用户 ID 不能为空');
  if (!Number.isInteger(start) || start < 0) throw new Error('start 必须是非负整数');
  if (!Number.isInteger(count) || count <= 0 || count > MAX_COLLECTION_COUNT) {
    throw new Error(`count 必须是 1-${MAX_COLLECTION_COUNT} 的整数`);
  }
  if (!Number.isFinite(pageDelayMs) || pageDelayMs < 0) throw new Error('pageDelayMs 必须是非负数字');

  const base = kind === 'book' ? BOOK_BASE : BASE;
  const referer = `${base}/people/${encodeURIComponent(userId)}/${status}/`;
  const headers = { Referer: referer, ...(cookies ? { Cookie: cookies } : {}) };
  const items: UserCollectionItem[] = [];
  const seen = new Set<string>();
  const warnings: string[] = [];
  let total: number | undefined;
  let nextStart: number | null = start;
  let interrupted = false;
  let duplicates = 0;
  const maxRequests = Math.ceil(count / PAGE_SIZE) + 2;

  for (let request = 0; request < maxRequests && items.length < count && nextStart !== null; request++) {
    if (request && pageDelayMs) await sleep(Math.round(pageDelayMs));
    const cursor = nextStart;
    const url = `${referer}?start=${cursor}&sort=time&rating=all&filter=all&mode=grid`;
    let page;
    try {
      page = parsePage(await fetchHtml(url, headers), kind, url);
    } catch (error) {
      if (!items.length) throw error;
      interrupted = true;
      warnings.push(`start=${cursor} 页面获取失败，已停止: ${error instanceof Error ? error.message : String(error)}`);
      break;
    }

    if (page.total !== undefined && total !== undefined && page.total !== total) {
      warnings.push(`start=${cursor} 收藏总数从 ${total} 变为 ${page.total}，分页期间可能有变动`);
    }
    total = page.total ?? total;
    if (page.expectedCount !== undefined && page.items.length < page.expectedCount) {
      warnings.push(`start=${cursor} 页面预计 ${page.expectedCount} 条，实际解析 ${page.items.length} 条`);
    }

    // Offsets count upstream rows, even when the same subject appeared on an earlier page.
    let consumed = 0;
    for (const item of page.items) {
      if (items.length === count) break;
      consumed++;
      if (seen.has(item.id)) duplicates++;
      else {
        seen.add(item.id);
        items.push(item);
      }
    }
    options.onProgress?.(items.length);
    if (consumed < page.items.length) {
      nextStart = cursor + consumed;
      break;
    }

    if (total !== undefined && cursor + (page.expectedCount ?? consumed) >= total) {
      nextStart = null;
      break;
    }
    nextStart = page.nextStart;
    if (nextStart === null) {
      if (total !== undefined && cursor + consumed < total) {
        warnings.push(`start=${cursor} 页面缺少下一页链接`);
        nextStart = cursor + consumed;
      }
      break;
    }
    if (nextStart <= cursor) {
      warnings.push(`start=${cursor} 页面返回了无效的下一页游标 ${nextStart}`);
      nextStart = null;
      break;
    }
    const lastDate = items.at(-1)?.date;
    if (options.stopBefore && lastDate && lastDate < options.stopBefore) break;
    if (request + 1 === maxRequests && items.length < count) {
      warnings.push(`达到请求页数上限，下一页从 start=${nextStart} 继续`);
    }
  }

  if (duplicates) warnings.push(`收藏分页中有 ${duplicates} 条重复记录，去重后保留 ${items.length} 条，可能有遗漏`);
  if (!warnings.length && total !== undefined && nextStart === null) {
    const expected = Math.min(count, Math.max(0, total - start));
    if (items.length < expected) warnings.push(`start=${start} 预计读取 ${expected} 条收藏，实际只有 ${items.length} 条`);
  }
  return { items, total, nextStart, partial: warnings.length > 0, warnings, ...(interrupted && { interrupted: true }) };
}

export function getUserCollectionPage(options: UserCollectionPageOptions): Promise<UserCollectionPage> {
  return loadUserCollectionPage(options);
}

/** Never silently replace a signed-in backup with public rows. */
export async function getUserCollectionPageWithSession(
  options: UserCollectionPageOptions, cookies?: string
): Promise<UserCollectionPage> {
  const header = cookies?.trim();
  if (!header) return getUserCollectionPage(options);
  try {
    return await loadUserCollectionPage(options, header);
  } catch (error) {
    if (!(error instanceof HttpRequestError && error.code === 'AUTH_REQUIRED')) throw error;
    const page = await getUserCollectionPage(options);
    return { ...page, partial: true, warnings: [STALE_SESSION_WARNING, ...page.warnings] };
  }
}
