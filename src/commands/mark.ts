import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { ensureAuth } from '../auth/index.js';
import {
  editSubjectRecord,
  getSubjectRecord,
  removeSubjectRecord,
  type RecordChange,
  type RecordPatch
} from '../api/record.js';
import type { SubjectActionKind, SubjectInterest } from '../api/mutations.js';
import { getSubjectTitle } from '../api/subject.js';
import { HttpRequestError } from '../api/common.js';
import { canPrompt } from '../ui/prompt.js';
import { readEditFile, STATUS_KEYS } from './edit-file.js';
import { describeRecord } from '../ui/record-editor.js';
import { commentPatch, nextDelayMs, runReview, type Operation, type WriteItem, type WriteTarget } from './record-review.js';
import { withSpinner } from '../ui/spinner.js';
import { CliArgumentError, createErrorPayload, withErrorHandler } from '../utils/error.js';
import { validateReviewOutput, type ReviewOutput } from './review-output.js';
import { formatResolvedLabel, parseSubjectRef, resolveSubject, resolveSubjectId } from './resolve.js';
import { parseDelaySeconds, sleep } from '../utils/timing.js';
import { ACCOUNT_WRITE_GROUP, formatStars, STATUS_LABELS, subjectLabel } from '../ui/output.js';

type Status = Exclude<SubjectInterest, 'none'>;

const PROFILES = {
  movie: { kind: 'movie', prefix: '', noun: '电影', measure: '部', example: '1292052' },
  book: { kind: 'book', prefix: 'book ', noun: '图书', measure: '本', example: '2567698' }
} as const;
type KindProfile = typeof PROFILES[SubjectActionKind];

interface WriteOptions extends ReviewOutput {
  file?: string;
  delay?: string;
  json?: boolean;
  dryRun?: boolean;
  tags?: string;
  private?: boolean;
  public?: boolean;
}

function interactive(opts: WriteOptions): boolean {
  return !opts.json && !opts.dryRun && canPrompt();
}

/** Picking a match identifies the subject; only the final preview authorizes a write. */
async function singleTarget(kind: SubjectActionKind, input: string | undefined, opts: WriteOptions): Promise<WriteTarget> {
  const target = await resolveSubject(kind, input ?? '', Boolean(opts.json), { prompt: interactive(opts), requireChoice: true });
  if ((target.searched || target.linked) && !opts.dryRun && !interactive(opts)) {
    throw new CliArgumentError(`按${target.linked ? '链接' : '名称'}修改需要交互确认；请改用 ID${kind === 'book' ? ' 或 ISBN' : ''}：${formatResolvedLabel(target)}`);
  }
  return { ref: { id: target.id }, title: target.title };
}

function readBatchLines(filePath: string): string[] {
  const lines = readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  if (lines.length === 0) throw new CliArgumentError(`批量文件为空: ${filePath}`);
  return lines;
}

/** Batch lines name subjects by ID (or ISBN for books) and never by title. */
function batchTargets(kind: SubjectActionKind, filePath: string): WriteTarget[] {
  return readBatchLines(filePath).map((line) => ({ ref: parseSubjectRef(kind, line) }));
}

async function writeTargets(kind: SubjectActionKind, id: string | undefined, opts: WriteOptions): Promise<WriteTarget[]> {
  return opts.file ? batchTargets(kind, opts.file) : [await singleTarget(kind, id, opts)];
}

function splitBatchLine(kind: SubjectActionKind, line: string, format: string): [WriteTarget, string] {
  const index = line.search(/[,\t]/);
  if (index <= 0) throw new CliArgumentError(`批量文件格式错误: ${line}。应为 ${format}`);
  return [{ ref: parseSubjectRef(kind, line.slice(0, index)) }, line.slice(index + 1).trim()];
}

function parseScore(value: unknown): number {
  const score = Number(value);
  if (!Number.isInteger(score) || score < 1 || score > 5) throw new CliArgumentError('评分必须是 1-5 的整数');
  return score;
}

/** Options shared by every edit: tags and visibility. */
function sharedPatch(opts: WriteOptions): RecordPatch {
  if (opts.private && opts.public) throw new CliArgumentError('--private 与 --public 不能同时使用');
  const patch: RecordPatch = {};
  if (opts.tags !== undefined) patch.tags = String(opts.tags).split(/[,，\s]+/).filter(Boolean);
  if (opts.private) patch.private = true;
  if (opts.public) patch.private = false;
  return patch;
}

function rejectMixedInput(opts: WriteOptions, hasInlineInput: boolean): void {
  if (opts.file && hasInlineInput) throw new CliArgumentError('--file 不能与单条模式参数同时使用');
}

/** Check for throttling before starting a write. A missing title alone is harmless. */
async function lookupWriteTitle(kind: SubjectActionKind, id: string) {
  try {
    return await getSubjectTitle(kind, id);
  } catch (error) {
    if (error instanceof HttpRequestError && (error.status === 429 || error.code === 'CHALLENGE')) throw error;
    return undefined;
  }
}

function describeChange(change: RecordChange): string {
  const after = describeRecord(change.after);
  if (!change.changed) return `无变化（${after}）`;
  const prefix = change.dryRun ? '[预览，未提交] ' : '';
  return `${prefix}${describeRecord(change.before)} → ${after}`;
}

async function runWrites(items: WriteItem[], opts: WriteOptions, profile: KindProfile, operation: Operation = 'patch'): Promise<void> {
  const delaySeconds = parseDelaySeconds(opts.delay);
  const review = interactive(opts);
  if (!review && (operation === 'editor' || opts.receipt !== undefined || opts.remaining !== undefined)) {
    throw new CliArgumentError('交互编辑、--receipt 和 --remaining 需要终端，不能与 --dry-run 或 --json 同用');
  }
  if (review) validateReviewOutput(opts);
  const auth = await withSpinner('正在检查登录状态...', () => ensureAuth(), !opts.json);
  if (review) return runReview(items, profile.kind, operation, auth, delaySeconds, opts);
  const options = { dryRun: opts.dryRun, ck: auth.ck };
  const results = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const name = 'id' in item.ref ? item.ref.id : `ISBN ${item.ref.isbn}`;
    try {
      const { change, title } = await withSpinner(`正在处理 ${name}...`, async () => {
        const id = await resolveSubjectId(item.ref);
        const title = item.title ?? await lookupWriteTitle(profile.kind, id);
        const change = operation === 'remove'
          ? await removeSubjectRecord(profile.kind, id, auth.cookies, options)
          : await editSubjectRecord(profile.kind, id, operation === 'comment' ? before => commentPatch(before, item.patch) : item.patch, auth.cookies, options);
        return { change, title };
      }, !opts.json);
      results.push({ ...item.ref, id: change.after.id, title, ok: true, ...change });
      if (!opts.json) console.log(`✓ ${subjectLabel(change.after.id, title)} ${describeChange(change)}`);
    } catch (error) {
      const { code, message } = createErrorPayload(error, { command: profile.prefix + 'record' }).error;
      results.push({ ...item.ref, ok: false, error: message, code });
      if (!opts.json) console.error(`✗ ${name}: ${message}`);
      if (code === 'RATE_LIMITED' || code === 'AUTH_REQUIRED' || (error instanceof Error && 'code' in error && error.code === 'CHALLENGE')) {
        for (const pending of items.slice(index + 1)) {
          results.push({ ...pending.ref, ok: false, attempted: false, code: 'NOT_ATTEMPTED', error: '批量操作已停止' });
        }
        break;
      }
    }
    const delayMs = nextDelayMs(index, items.length, delaySeconds);
    if (delayMs > 0) await sleep(delayMs);
  }

  const okCount = results.filter((result) => result.ok).length;
  if (opts.json) console.log(JSON.stringify(results, null, 2));
  else if (items.length > 1) console.log(`done: ${okCount}/${results.length}`);
  if (okCount !== results.length) process.exitCode = 1;
}

function addWriteOptions(command: Command, batchHelp: string): Command {
  return command
    .option('--tags <tags>', '设置标签（逗号或空格分隔，覆盖原有标签）')
    .option('--private', '仅自己可见（新增默认私密，修改沿用原可见性）')
    .option('--public', '设为公开（不发广播）')
    .option('--dry-run', '预览修改和可见性，不提交')
    .option('--file <path>', batchHelp)
    .option('--receipt <path>', '交互结束后写入 JSON 回执（不含短评）')
    .option('--delay <seconds>', '批量请求间隔（秒），默认随机 1-2 秒')
    .option('--json', '以 JSON 输出，不询问确认')
    .addHelpText('after', '\n交互终端先预览：输入编号编辑，私密修改回车提交，公开需输入 y。管道或 --json 请先用 --dry-run。');
}

function registerKindCommands(parent: Command, profile: KindProfile): void {
  const { kind, prefix, noun, measure, example } = profile;
  const statusLabels = STATUS_LABELS[kind];
  const keys = STATUS_KEYS[kind];
  const statusFlags = (Object.keys(keys) as Status[]).map(status => ({ status, key: keys[status], flag: `--${keys[status]}` }));
  const subjectArg = kind === 'book' ? 'query' : 'id-or-title';
  const missing = `请提供${noun}（ID${kind === 'book' ? '、ISBN' : ''}或名称）或使用 --file`;
  const group = (command: Command) => command.helpGroup(ACCOUNT_WRITE_GROUP)
    .addHelpText('after', '\n按名称或豆瓣条目链接修改需交互确认。单条四位数字按名称查，指定 ID 用 id:数字。');
  const statusHelp = statusFlags.map(({ flag }) => flag).join(' / ');

  const edit = group(parent.command(`edit [${subjectArg}]`))
    .description(`交互编辑${noun}记录，或预览并提交 JSON 草稿 [需登录]`)
    .option('--file <path>', 'JSON 数组：id、status、可选 score、comment、tags、private；- 从标准输入预览')
    .option('--receipt <path>', '交互结束后写入 JSON 回执（不含短评）')
    .option('--remaining <path>', '交互提交失败时仅另存尚未尝试的草稿')
    .option('--private', '仅自己可见（新增默认私密）')
    .option('--public', '公开，需要输入 y 确认')
    .option('--delay <seconds>', '条目间隔（秒），默认随机 1-2 秒')
    .option('--dry-run', '只预览文件，不提交')
    .option('--json', '以 JSON 输出文件预览，需与 --dry-run 同用')
    .addHelpText('after', `\nstatus: ${statusFlags.map(flag => flag.key).join(' / ')}。预览时输入编号编辑，-编号跳过，q 取消。`);
  edit.action(withErrorHandler({ command: `${prefix}edit` }, async (id: string | undefined, opts) => {
    rejectMixedInput(opts, Boolean(id));
    if (!id && !opts.file) throw new CliArgumentError(missing);
    if (opts.file === '-' && !opts.dryRun) throw new CliArgumentError('标准输入仅允许 --dry-run 预览');
    if (opts.remaining !== undefined && !opts.file) throw new CliArgumentError('--remaining 需要 --file');
    if (!interactive(opts) && !(opts.file && opts.dryRun)) throw new CliArgumentError('edit 需要交互式终端；仅预览请用 --file 和 --dry-run');
    const patch = sharedPatch(opts);
    if (opts.file) return runWrites(readEditFile(opts.file, kind, patch.private), opts, profile);
    await runWrites([{ ...await singleTarget(kind, id, opts), patch }], opts, profile, 'editor');
  }));

  const mark = group(parent.command(`mark [${subjectArg}]`))
    .description(`标记${noun}状态（${statusFlags.map(({ status }) => statusLabels[status]).join('/')}），终端中不指定状态则进入编辑 [需登录]`);
  for (const { flag, status } of statusFlags) mark.option(flag, `标记为“${statusLabels[status]}”`);
  addWriteOptions(mark, `批量模式：每行一个${kind === 'book' ? ' ID 或 ISBN' : '条目 ID'}`).action(withErrorHandler({
    command: `${prefix}mark`,
    options: `状态：${statusHelp}（三选一）`,
    suggestion: `可尝试：douban ${prefix}mark ${example} --wish`
  }, async (id: string | undefined, opts) => {
    rejectMixedInput(opts, Boolean(id));
    const selected = statusFlags.filter(({ key }) => opts[key]);
    const startEditing = !selected.length && id && interactive(opts);
    if (!startEditing && selected.length !== 1) throw new CliArgumentError(`必须且只能选择 ${statusHelp} 之一`);
    if (!id && !opts.file) throw new CliArgumentError(missing);
    const patch = { ...sharedPatch(opts), status: selected[0]?.status };
    const targets = await writeTargets(kind, id, opts);
    await runWrites(targets.map(target => ({ ...target, patch })), opts, profile, startEditing ? 'editor' : 'patch');
  }));

  const rate = group(parent.command(`rate [${subjectArg}] [comment]`))
    .description(`给${noun}评分（1-5），默认标记为“${statusLabels.collect}”；短评可选 [需登录]`)
    .option('--score <score>', '单条模式评分（1-5）')
    .option(`--${keys.do}`, `评分同时标为“${statusLabels.do}”，批量时适用于全部条目`);
  addWriteOptions(rate, '批量模式：每行 <id>,<score>，短评可写在后面').action(withErrorHandler({
    command: `${prefix}rate`,
    options: '评分范围：1-5；短评可选',
    suggestion: `可尝试：douban ${prefix}rate ${example} --score 5 "值得重看"`
  }, async (id: string | undefined, comment: string | undefined, opts) => {
    rejectMixedInput(opts, Boolean(id || comment || opts.score));
    if (!id && !opts.file) throw new CliArgumentError(missing);
    const shared: RecordPatch = { ...sharedPatch(opts), status: opts[keys.do] ? 'do' : 'collect' };
    const withComment = (patch: RecordPatch, text: string): RecordPatch => {
      const body = text.trim();
      return body ? { ...patch, comment: body } : patch;
    };
    let items: WriteItem[];
    if (opts.file) {
      items = readBatchLines(String(opts.file)).map((line) => {
        const [target, rest] = splitBatchLine(kind, line, '<id>,<score>');
        const split = rest.search(/[,\t]/);
        const score = split < 0 ? rest : rest.slice(0, split);
        const text = split < 0 ? '' : rest.slice(split + 1);
        return { ...target, patch: withComment({ ...shared, rating: parseScore(score) }, text) };
      });
    } else {
      const rating = parseScore(opts.score);
      const target = await singleTarget(kind, id, opts);
      items = [{ ...target, patch: withComment({ ...shared, rating }, String(comment ?? '')) }];
    }
    await runWrites(items, opts, profile);
  }));

  const comment = group(parent.command(`comment [${subjectArg}] [text]`))
    .description(`发布或修改${noun}短评，保留原状态（未标记时标为“${statusLabels.collect}”） [需登录]`);
  addWriteOptions(comment, '批量模式：每行 <id>,<comment> 或 <id>\\t<comment>').action(withErrorHandler({
    command: `${prefix}comment`,
    suggestion: `可尝试：douban ${prefix}comment ${example} "值得重看"`
  }, async (id: string | undefined, text: string | undefined, opts) => {
    rejectMixedInput(opts, Boolean(id || text));
    if (!id && !opts.file) throw new CliArgumentError(missing);
    const shared = sharedPatch(opts);
    const emptyComment = new CliArgumentError(`短评内容不能为空。单条模式：douban ${prefix}comment <id> "短评"`);
    let items: WriteItem[];
    if (opts.file) {
      items = readBatchLines(String(opts.file)).map((line) => {
        const [target, body] = splitBatchLine(kind, line, '<id>,<comment>');
        if (!body) throw emptyComment;
        return { ...target, patch: { ...shared, comment: body } };
      });
    } else {
      const body = String(text ?? '').trim();
      if (!body) throw emptyComment;
      const target = await singleTarget(kind, id, opts);
      items = [{ ...target, patch: { ...shared, comment: body } }];
    }
    await runWrites(items, opts, profile, 'comment');
  }));

  const unmark = group(parent.command(`unmark [${subjectArg}]`))
    .description(`取消${noun}标记，同时删除评分、短评和标签（交互终端需输入 y） [需登录]`)
    .option('--dry-run', '只预览修改，不提交')
    .option('--receipt <path>', '交互结束后写入 JSON 回执（不含短评）')
    .option('--file <path>', `批量模式：每行一个${kind === 'book' ? ' ID 或 ISBN' : '条目 ID'}`)
    .option('--delay <seconds>', '批量请求间隔（秒），默认随机 1-2 秒')
    .option('--json', '以 JSON 输出，不询问确认');
  unmark.action(withErrorHandler({
    command: `${prefix}unmark`,
    suggestion: `可尝试：douban ${prefix}unmark ${example} --dry-run`
  }, async (id: string | undefined, opts) => {
    rejectMixedInput(opts, Boolean(id));
    if (!id && !opts.file) throw new CliArgumentError(missing);
    const targets = await writeTargets(kind, id, opts);
    await runWrites(targets.map(target => ({ ...target, patch: {} })), opts, profile, 'remove');
  }));

  // Reading your own record is not a write: it sits with the account or book reads.
  parent.command(`record <${subjectArg}>`)
    .helpGroup(kind === 'book' ? '图书:' : '账号:')
    .description(`我对某${measure}${noun}的记录（状态、评分、短评、标签、可见性） [需登录]`)
    .option('--json', '以 JSON 输出')
    .action(withErrorHandler({
      command: `${prefix}record`,
      suggestion: `可尝试：douban ${prefix}record ${example}`
    }, async (query: string, opts) => {
      const target = await resolveSubject(kind, query, Boolean(opts.json));
      const auth = await withSpinner('正在检查登录状态...', () => ensureAuth(), !opts.json);
      const [record, title] = await withSpinner('正在读取记录...', () => Promise.all([
        getSubjectRecord(kind, target.id, auth.cookies),
        target.title ?? getSubjectTitle(kind, target.id).catch(() => undefined)
      ]), !opts.json);
      if (opts.json) {
        console.log(JSON.stringify({ ...(title ? { title } : {}), ...record }, null, 2));
        return;
      }
      console.log(`\n${subjectLabel(record.id, title)}: ${statusLabels[record.status]}`);
      console.log(`评分: ${formatStars(record.rating)}`);
      console.log(`标签: ${record.tags.length > 0 ? record.tags.join(' ') : '-'}`);
      console.log(`可见性: ${record.private ? '仅自己可见' : '公开'}`);
      console.log(`短评: ${record.comment || '-'}`);
      console.log(`链接: ${record.url}`);
    }));
}

export function registerMarkCommands(program: Command, bookCommand: Command): void {
  registerKindCommands(program, PROFILES.movie);
  registerKindCommands(bookCommand, PROFILES.book);
}
