import { parseIsbn, resolveBookIdByIsbn, searchBooks } from '../api/book.js';
import { searchMovies, type SearchItem } from '../api/search.js';
import type { SubjectKind } from '../api/subject.js';
import { getOptionalSessionCookies } from '../auth/index.js';
import { ask, canPrompt } from '../ui/prompt.js';
import { compactNumber, subjectLabel } from '../ui/output.js';
import { AmbiguousMatchError, CliArgumentError, printWarnings } from '../utils/error.js';
import { isNumericId } from '../utils/parsing.js';

export interface ResolvedSubject {
  id: string;
  title?: string;
  /** Matched by searching a title, so it may not be the one the user meant. */
  searched: boolean;
  linked?: true;
  /** Search rating, when the match came from search. */
  rating?: string;
  /** Search subtitle: author / publisher / year, or movie year / type. */
  meta?: string;
}

export interface ResolveOptions {
  /** When false, never ask which match to use. Default: prompt in a terminal unless quiet. */
  prompt?: boolean;
  /** A write must never pick a candidate on an empty answer. */
  requireChoice?: boolean;
}

const NOUN = { movie: '电影', book: '图书' } as const;

/** Extract an ID locally. Never fetch a supplied URL or search its query string. */
export function parseSubjectLink(text: string): { kind: SubjectKind; id: string } | undefined {
  const match = text.match(/^(?:https?:\/\/)?(?:(movie|book)\.douban\.com|m\.douban\.com\/(movie|tv|book))\/subject\/([1-9]\d{0,8})\/?(?:[?#]\S*)?$/i);
  if (!match) return;
  const kind = (match[1] ?? match[2]).toLowerCase() === 'book' ? 'book' : 'movie';
  return { kind, id: match[3] };
}

export function subjectLinkId(kind: SubjectKind, text: string): string | undefined {
  if (!/^(?:[a-z][\w+.-]*:\/\/|\/\/|(?:[\w-]+\.)*douban\.com\/)/i.test(text)) return;
  const link = parseSubjectLink(text);
  if (!link) throw new CliArgumentError(`请提供豆瓣${NOUN[kind]}条目链接（${kind}.douban.com/subject/ID/）`);
  if (link.kind !== kind) {
    const command = link.kind === 'book' ? 'book info' : 'movie';
    throw new CliArgumentError(`这是${NOUN[link.kind]}链接，请用 douban ${command} ${link.id}`);
  }
  return link.id;
}

interface ResolveCandidate {
  id: string;
  title: string;
  rating: string;
  rating_count: number;
  meta: string;
}

function extraField(value: string | undefined): string | undefined {
  return value && value !== '-' ? value : undefined;
}

function bookTitleKey(title: string): string {
  return title.toLowerCase().split(/\s*[:：]/, 1)[0];
}

function movieCandidate(item: SearchItem): ResolveCandidate {
  const meta = [
    item.type === 'tv' ? '剧集' : '电影',
    item.year,
    extraField(item.meta)
  ].filter((value): value is string => Boolean(value)).join(' · ');
  return {
    id: item.id,
    title: item.title,
    rating: item.rating,
    rating_count: item.rating_count ?? 0,
    meta: meta || '-'
  };
}

/** Exact title, then (books only) the part before a subtitle; movies skip that — sequels use a colon too. */
function matchingChoices(kind: SubjectKind, query: string, candidates: ResolveCandidate[]): {
  choices: ResolveCandidate[];
  sameTitle: boolean;
} {
  const wanted = query.toLowerCase();
  const exact = candidates.filter((item) => item.title.toLowerCase() === wanted);
  if (exact.length > 0) return { choices: exact, sameTitle: true };
  if (kind === 'book') {
    const prefix = candidates.filter((item) => bookTitleKey(item.title) === wanted);
    if (prefix.length > 0) return { choices: prefix, sameTitle: true };
  }
  return { choices: candidates, sameTitle: false };
}

function formatChoiceExtras(item: ResolveCandidate): string {
  return [
    extraField(item.rating),
    item.rating_count > 0 ? `${compactNumber(item.rating_count)}人评价` : undefined,
    extraField(item.meta)
  ].filter((value): value is string => Boolean(value)).join(' · ');
}

function formatChoice(item: ResolveCandidate, withTitle: boolean): string {
  const extras = formatChoiceExtras(item);
  if (withTitle) {
    const label = subjectLabel(item.id, item.title);
    return extras ? `${label} ${extras}` : label;
  }
  return extras ? `${extras}  ${item.id}` : item.id;
}

function sameTitleNoun(kind: SubjectKind, count: number): string {
  return kind === 'book' ? `${count} 个版本` : `${count} 部同名作品`;
}

async function askChoiceIndex(count: number, required = false): Promise<number | null> {
  while (true) {
    const answer = (await ask(required ? '请输入条目编号，q 取消：' : '编号，回车用 1，q 取消：')).toLowerCase();
    if (answer === 'q' || answer === 'n') return null;
    if (!answer && !required) return 0;
    const index = Number(answer);
    if (Number.isInteger(index) && index >= 1 && index <= count) return index - 1;
    console.error(`请输入 1-${count} 的编号`);
  }
}

/**
 * Label used in match lines and write confirmations: title, id, rating and edition.
 */
export function formatResolvedLabel(subject: Pick<ResolvedSubject, 'id' | 'title' | 'rating' | 'meta'>): string {
  const extras = [extraField(subject.rating), extraField(subject.meta)];
  const suffix = extras.filter((value): value is string => Boolean(value)).join(' · ');
  const label = subjectLabel(subject.id, subject.title);
  return suffix ? `${label} ${suffix}` : label;
}

export type SubjectRef = { id: string } | { isbn: string };

/** A mistyped ISBN must not fall through to a title search. */
export function bookIsbn(text: string): string | null {
  const isbn = parseIsbn(text);
  if (!isbn && /^[\dXx\s-]+$/.test(text) && text.replace(/[\s-]/g, '').length >= 10) {
    throw new CliArgumentError('ISBN 格式或校验位错误，请核对数字');
  }
  return isbn;
}

/** Batch files identify an exact subject and never search. */
export function parseSubjectRef(kind: SubjectKind, value: string): SubjectRef {
  const text = value.trim();
  const isbn = kind === 'book' ? bookIsbn(text) : null;
  if (isbn) return { isbn };
  if (isNumericId(text) && text.length < 10) return { id: text };
  throw new CliArgumentError(`无效${NOUN[kind]} ID${kind === 'book' ? ' 或 ISBN' : ''}: ${value}`);
}

export async function resolveSubjectId(ref: SubjectRef): Promise<string> {
  return 'id' in ref ? ref.id : resolveBookIdByIsbn(ref.isbn);
}

function toMatch({ id, title, rating, meta }: ResolveCandidate) {
  return { id, title, rating: extraField(rating), meta: extraField(meta) };
}

async function pickResolved(
  kind: SubjectKind,
  query: string,
  candidates: ResolveCandidate[],
  quiet: boolean,
  options: ResolveOptions
): Promise<ResolvedSubject> {
  const { choices, sameTitle } = matchingChoices(kind, query, candidates);
  if (choices.length === 0) throw new Error(`未找到${NOUN[kind]}：${query}`);

  const shouldPrompt = !quiet && options.prompt !== false && canPrompt()
    && (choices.length > 1 || (options.requireChoice && !sameTitle));
  let index = 0;

  if (shouldPrompt) {
    const header = sameTitle
      ? `🔎 《${choices[0].title}》有 ${sameTitleNoun(kind, choices.length)}：`
      : `🔎 未找到与“${query}”完全同名的${NOUN[kind]}，搜索结果：`;
    console.error(`\n${header}`);
    choices.forEach((item, choiceIndex) => {
      console.error(`  ${choiceIndex + 1}  ${formatChoice(item, item.title !== query)}`);
    });
    const selected = await askChoiceIndex(choices.length, options.requireChoice);
    if (selected === null) throw new CliArgumentError('已取消');
    index = selected;
  } else if (choices.length > 1) {
    const message = sameTitle
      ? `《${choices[0].title}》有 ${sameTitleNoun(kind, choices.length)}，请指定其中一个`
      : `未找到与“${query}”完全同名的${NOUN[kind]}，请从搜索结果中指定`;
    throw new AmbiguousMatchError(message, choices.map(toMatch));
  } else if (!sameTitle) {
    const message = `未找到与“${query}”完全同名的${NOUN[kind]}，已匹配 ${formatChoice(choices[0], true)}`;
    if (quiet) printWarnings([message]);
    else console.log(`\n🔎 ${message}`);
  }

  const resolved = { ...toMatch(choices[index]), searched: true };
  if (!quiet && (shouldPrompt || sameTitle)) {
    console.log(`\n🔎 已匹配为 ${formatResolvedLabel(resolved)}`);
  }
  return resolved;
}

/**
 * What the user typed as a subject: an ID, an ISBN for books (resolved
 * exactly) or a title (the best search match, printed unless quiet).
 */
export async function resolveSubject(
  kind: SubjectKind,
  input: string,
  quiet: boolean,
  options: ResolveOptions = {}
): Promise<ResolvedSubject> {
  const raw = input.trim();
  const byTitle = raw.startsWith('title:');
  const query = byTitle ? raw.slice(6).trim() : raw;
  if (raw.startsWith('id:')) {
    const id = raw.slice(3).trim();
    if (!isNumericId(id) || id.length >= 10) throw new CliArgumentError('id: 后请填写豆瓣条目 ID');
    return { id, searched: false };
  }
  if (!query) throw new CliArgumentError(`请提供${NOUN[kind]} ID${kind === 'book' ? '、ISBN 或书名' : '或片名'}`);
  const linkedId = subjectLinkId(kind, query);
  if (linkedId) return { id: linkedId, searched: false, linked: true };
  const isbn = kind === 'book' && !byTitle ? bookIsbn(query) : null;
  if (isbn) {
    const id = await resolveBookIdByIsbn(isbn);
    if (!quiet) console.log(`\n🔎 ISBN ${isbn} 对应条目 ${id}`);
    return { id, searched: false };
  }
  // Four-digit titles such as 1984 and 1917 must go through title confirmation.
  if (!byTitle && isNumericId(query) && query.length !== 4 && query.length < 10) return { id: query, searched: false };

  const warnings: string[] = [];
  const cookies = await getOptionalSessionCookies();
  const search = { cookies, warnings, firstPageOnly: true };
  const candidates = kind === 'movie'
    ? (await searchMovies(query, 0, 20, search)).map(movieCandidate)
    : await searchBooks(query, 0, 20, search);
  printWarnings(warnings);
  return pickResolved(kind, query, candidates, quiet, options);
}
