import { Command, Help } from 'commander';
import { resolveBookIdByIsbn } from '../api/book.js';
import { isRecord, STALE_SESSION_WARNING } from '../api/common.js';
import { searchSubjects, type SearchReadOptions, type SubjectSearchResult } from '../api/search.js';
import type { SubjectKind } from '../api/subject.js';
import { getOptionalSessionCookies } from '../auth/index.js';
import { CliArgumentError, createErrorPayload, withErrorHandler } from '../utils/error.js';
import { parseDelaySeconds, sleep } from '../utils/timing.js';
import { readJsonArray } from './json-input.js';
import { bookIsbn, subjectLinkId } from './resolve.js';
import { STATUS_KEYS } from './edit-file.js';
import { ACCOUNT_WRITE_GROUP } from '../ui/output.js';

interface Query {
  title: string;
  linkedId?: string;
  isbn?: string;
  year?: string;
  type?: string;
  author?: string;
  publisher?: string;
}

function parseQuery(value: unknown, kind: SubjectKind): Query {
  const row = typeof value === 'string' ? { title: value } : value;
  const fields = kind === 'book' ? ['title', 'year', 'type', 'author', 'publisher'] : ['title', 'year', 'type'];
  if (!isRecord(row) || typeof row.title !== 'string' || !row.title.trim()
    || Object.keys(row).some(key => !fields.includes(key))) {
    throw new CliArgumentError(`输入须为名称字符串或包含 title 的对象，可用字段：${fields.join('、')}`);
  }
  const { year, type, author, publisher } = row;
  const filtered = Object.keys(row).length > 1;
  const linkedId = subjectLinkId(kind, row.title.trim());
  if (linkedId) {
    if (filtered) throw new CliArgumentError('条目链接只解析 ID，不能附加筛选条件');
    return { title: row.title.trim().split(/[?#]/)[0], linkedId };
  }
  const isbn = kind === 'book' ? bookIsbn(row.title.trim()) : null;
  if (isbn) {
    if (filtered) throw new CliArgumentError('ISBN 直接查条目，不能附加筛选条件');
    return { title: row.title.trim(), isbn };
  }
  if (year !== undefined && ((typeof year !== 'string' && typeof year !== 'number') || !/^\d{4}$/.test(String(year)))) throw new CliArgumentError('year 必须是四位年份');
  if (type !== undefined && type !== kind && !(kind === 'movie' && type === 'tv')) throw new CliArgumentError('type 与条目类型不符');
  const query: Query = { title: row.title.trim() };
  if (year !== undefined) query.year = String(year);
  if (typeof type === 'string') query.type = type;
  for (const [key, text] of [['author', author], ['publisher', publisher]] as const) {
    if (text === undefined) continue;
    if (typeof text !== 'string' || !text.trim()) throw new CliArgumentError(`${key} 需要非空字符串`);
    query[key] = text.trim();
  }
  return query;
}

function rank(query: Query, hits: SubjectSearchResult[]) {
  // Always keep the first suggestions: a near match may be the intended title,
  // even when other works have exactly the spelling the user supplied.
  const wanted = query.title.toLowerCase();
  const matches = hits.map(({ id, title, type, year, subtitle, rating }) => {
    // Only compare identified fields, never a substring anywhere in the card.
    const parts = type === 'book' ? subtitle.split(/\s+\/\s+/) : [];
    const date = parts.findIndex((part, i) => i > 0 && /^\d{4}(?:[-.]\d{1,2}){0,2}$/.test(part));
    const published = year || parts[date]?.slice(0, 4);
    const exact = title.toLowerCase() === wanted
      && (!query.year || published === query.year)
      && (!query.type || type === query.type)
      && (!query.author || (date > 0 && parts[0] === query.author))
      && (!query.publisher || (date > 0 && parts[date + 1] === query.publisher));
    return { id, title, type, year: published, subtitle, rating, exact };
  });
  const exact = matches.filter(hit => hit.exact);
  const status = !matches.length ? 'not_found' : exact.length > 1 ? 'ambiguous' : exact.length === 1 ? 'matched' : 'near';
  return { status, ...(status === 'matched' && { id: exact[0].id }), matches: matches.filter((hit, i) => hit.exact || i < 3) };
}

async function resolveBatch(kind: SubjectKind, queries: Query[], delay: number) {
  const cache = new Map<string, { hits: SubjectSearchResult[]; warnings: string[]; isbnId?: string; hasMore?: boolean }>();
  const items = [];
  let stopped = false;
  let partial = false;
  // ISBN-only batches never need a login. Reuse the same search context so
  // an expired session falls back to anonymous access just once per batch.
  let session: SearchReadOptions | undefined;
  for (const { linkedId, isbn, ...query } of queries) {
    if (linkedId) {
      items.push({ query, status: 'url', id: linkedId, matches: [], warnings: [] });
      continue;
    }
    const key = isbn ?? query.title.toLowerCase();
    let result = cache.get(key);
    if (!result && stopped) {
      items.push({ query, status: 'not_attempted' });
      continue;
    }
    if (!result) {
      if (cache.size && delay) await sleep(delay);
      const warnings: string[] = [];
      try {
        if (isbn) result = { isbnId: await resolveBookIdByIsbn(isbn), hits: [], warnings };
        else {
          session ??= { cookies: await getOptionalSessionCookies(), firstPageOnly: true };
          session.warnings = warnings;
          session.page = {};
          const hits = await searchSubjects(kind, query.title, 0, 20, session);
          result = { hits, warnings, hasMore: session.page.nextStart != null };
        }
      } catch (error) {
        const detail = createErrorPayload(error, { command: kind === 'book' ? 'book resolve' : 'resolve' }).error;
        // A missing edition is a normal lookup result, not a failed batch.
        if (isbn && detail.code === 'NOT_FOUND') result = { hits: [], warnings };
        else {
          items.push({ query, status: 'error', error: detail });
          stopped = true;
          partial = true;
          continue;
        }
      }
      cache.set(key, result);
    }
    const match = result.isbnId ? { status: 'isbn', id: result.isbnId, matches: [] } : rank(query, result.hits);
    if (result.warnings.length) {
      partial = true;
      if (result.warnings.some(warning => warning !== STALE_SESSION_WARNING)) stopped = true;
      if (match.status === 'matched') { match.status = 'incomplete'; delete match.id; }
    }
    const scope = isbn ? {} : { checked: result.hits.length, hasMore: result.hasMore };
    items.push({ query, ...match, ...scope, warnings: result.warnings });
  }
  return { kind, partial, items };
}

function addResolve(parent: Command, kind: SubjectKind) {
  const command = kind === 'book' ? 'book resolve' : 'resolve';
  parent.command('resolve [titles...]')
    .helpGroup(kind === 'book' ? '图书:' : '电影:')
    .description('批量核对名称和候选 ID；豆瓣条目链接只在本地提取 ID')
    .option('--file <path>', `JSON 数组，元素为名称或 {title, year?, type?${kind === 'book' ? ', author?, publisher?' : ''}}；- 从标准输入读取`)
    .addHelpText('after', '\n仅检查搜索首页，matched 表示这页中只有一个精确匹配。')
    .option('--delay <seconds>', '不同查询的间隔（秒）', '3')
    .option('--json', '按输入顺序输出匹配状态和候选项')
    .action(withErrorHandler({ command }, async (titles: string[], opts) => {
      if (opts.file !== undefined && titles.length) throw new CliArgumentError('名称与 --file 不能同时使用');
      const input = opts.file === undefined ? titles : readJsonArray(opts.file);
      if (!input.length || input.length > 20) throw new CliArgumentError('一次请提供 1–20 个名称');
      const result = await resolveBatch(kind, input.map(value => parseQuery(value, kind)), parseDelaySeconds(opts.delay) * 1000);
      if (opts.json) console.log(JSON.stringify(result));
      else for (const item of result.items) {
        console.log(`${item.query.title} · ${item.status}${'id' in item && item.id ? ` · ${item.id}` : ''}`);
        if ('matches' in item) for (const hit of item.matches) console.log(`  ${hit.id}  ${hit.title}  ${hit.type === 'book' ? '' : hit.year ?? ''} ${hit.subtitle}`);
        if ('hasMore' in item && item.hasMore) console.log(`  仅核对首页 ${item.checked} 个候选，还有更多搜索结果`);
        if ('error' in item && item.error) console.error(item.error.message);
        if ('warnings' in item) for (const warning of item.warnings) console.error(`⚠️ ${warning}`);
      }
      if (result.partial) process.exitCode = 2;
    }));
}

export function registerAgentCommands(program: Command, book: Command): void {
  addResolve(program, 'movie');
  addResolve(book, 'book');
  program.command('capabilities [path...]')
    .helpGroup('工具:')
    .description('离线查看命令、参数和账号写入操作，例如 capabilities book edit --json')
    .option('--json', '以 JSON 输出')
    .action(withErrorHandler({ command: 'capabilities' }, async (path: string[], opts) => {
      const help = new Help();
      const bookOnly = path[0] === 'book';
      const commands = bookOnly ? help.visibleCommands(book) : help.visibleCommands(program).flatMap(cmd =>
        cmd === book ? help.visibleCommands(book) : [cmd]);
      const name = (cmd: Command) => (cmd.parent === book ? 'book ' : '') + cmd.name();
      const writes = (cmd: Command) => cmd.helpGroup() === ACCOUNT_WRITE_GROUP;
      const version = program.version();
      if (path.length === (bookOnly ? 1 : 0)) {
        console.log(opts.json ? JSON.stringify({
          version, commands: Object.fromEntries(commands.map(cmd => [name(cmd), cmd.options.map(opt => opt.long)])),
          accountWrites: commands.filter(writes).map(name)
        }) : commands.map(name).join('\n'));
        return;
      }
      const key = path.join(' ');
      const selected = commands.find(cmd => name(cmd) === key || cmd.aliases().some(alias =>
        (cmd.parent === book ? 'book ' : '') + alias === key));
      if (!selected) throw new CliArgumentError(`未知命令：${key}`);
      if (!opts.json) return void console.log(selected.helpInformation());
      console.log(JSON.stringify({
        version, command: name(selected), accountWrite: writes(selected), usage: selected.usage(), description: selected.description(),
        arguments: selected.registeredArguments.map(arg => ({ name: arg.name(), required: arg.required, variadic: arg.variadic })),
        options: selected.options.map(option => ({
          flags: option.flags, required: option.mandatory, description: option.description,
          value: option.required ? 'required' : option.optional ? 'optional' : 'none'
        })),
        ...(selected.name() === 'edit' && { draftStatuses: Object.values(STATUS_KEYS[bookOnly ? 'book' : 'movie']) })
      }));
    }));
}
