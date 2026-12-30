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

function movieCandidate(item: SearchItem): ResolveCandidate {
  const meta = [item.type === 'tv' ? '剧集' : '电影', item.year, extraField(item.meta)].filter(Boolean).join(' · ');
  return { ...item, meta };
}

/** Exact title, then (books only) the part before a subtitle; movies skip that — sequels use a colon too. */
function matchingChoices(kind: SubjectKind, query: string, candidates: ResolveCandidate[]) {
  const wanted = query.toLowerCase();
  let matches = candidates.filter(item => item.title.toLowerCase() === wanted);
  if (!matches.length && kind === 'book') {
    matches = candidates.filter(item => item.title.toLowerCase().split(/\s*[:：]/, 1)[0] === wanted);
  }
  return matches;
}

type Label = Pick<ResolvedSubject, 'id' | 'title' | 'rating' | 'meta'> & { rating_count?: number };

export function formatResolvedLabel(item: Label, withTitle = true): string {
  const votes = item.rating_count && item.rating_count > 0 ? `${compactNumber(item.rating_count)}人评价` : '';
  const extras = [extraField(item.rating), votes, extraField(item.meta)].filter(Boolean).join(' · ');
  return withTitle
    ? [subjectLabel(item.id, item.title), extras].filter(Boolean).join(' ')
    : [extras, item.id].filter(Boolean).join('  ');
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
  if (!candidates.length) throw new Error(`未找到${NOUN[kind]}：${query}`);
  const matches = matchingChoices(kind, query, candidates);
  const sameTitle = matches.length > 0;
  const choices = sameTitle ? matches : candidates;
  const label = sameTitle
    ? `《${choices[0].title}》有 ${choices.length} ${kind === 'book' ? '个版本' : '部同名作品'}`
    : `未找到与“${query}”完全同名的${NOUN[kind]}`;

  const shouldPrompt = !quiet && options.prompt !== false && canPrompt()
    && (choices.length > 1 || (options.requireChoice && !sameTitle));
  let index = 0;

  if (shouldPrompt) {
    console.error(`\n🔎 ${label}${sameTitle ? '' : '，搜索结果'}：`);
    choices.forEach((item, choiceIndex) => {
      console.error(`  ${choiceIndex + 1}  ${formatResolvedLabel(item, item.title !== query)}`);
    });
    const selected = await askChoiceIndex(choices.length, options.requireChoice);
    if (selected === null) throw new CliArgumentError('已取消');
    index = selected;
  } else if (choices.length > 1) {
    const hint = sameTitle ? '请指定其中一个' : '请从搜索结果中指定';
    throw new AmbiguousMatchError(`${label}，${hint}`, choices.map(toMatch));
  } else if (!sameTitle) {
    const message = `${label}，已匹配 ${formatResolvedLabel(choices[0])}`;
    if (quiet) printWarnings([message]);
    else console.log(`\n🔎 ${message}`);
  }

  const resolved = { ...toMatch(choices[index]), searched: true };
  if (!quiet && (shouldPrompt || sameTitle)) {
    console.log(`\n🔎 已匹配为 ${formatResolvedLabel(resolved)}`);
  }
  return resolved;
}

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
