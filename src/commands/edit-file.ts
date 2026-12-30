import { readInputText, readJsonArray } from './json-input.js';
import { isRecord } from '../api/common.js';
import { validateRecordPatch, type RecordPatch } from '../api/record.js';
import type { SubjectKind } from '../api/subject.js';
import { CliArgumentError } from '../utils/error.js';
import { parseSubjectRef, type SubjectRef } from './resolve.js';

export const STATUS_KEYS = {
  movie: { wish: 'wish', collect: 'watched', do: 'watching' },
  book: { wish: 'wish', collect: 'read', do: 'reading' }
} as const;

export interface WriteItem {
  ref: SubjectRef;
  title?: string;
  patch: RecordPatch;
}

/** Validate the whole file before login or ISBN lookup. Never echo a draft in an error. */
function parseBatch<T>(rows: T[], unit: '行' | '条', parse: (row: T) => WriteItem | undefined) {
  const seen = new Set<string>();
  const items: WriteItem[] = [];
  for (const [index, row] of rows.entries()) {
    try {
      const item = parse(row);
      if (!item) continue;
      const key = 'id' in item.ref ? item.ref.id : item.ref.isbn;
      if (seen.has(key)) throw new CliArgumentError('重复条目，请合并后再提交');
      seen.add(key);
      validateRecordPatch(item.patch);
      items.push(item);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      throw new CliArgumentError(`第 ${index + 1} ${unit}：${error.message}`);
    }
  }
  if (!items.length) throw new CliArgumentError('批量文件为空');
  return items;
}

export function ratingFields(value: unknown, text = ''): RecordPatch {
  const rating = Number(value);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new CliArgumentError('评分必须是 1-5 的整数');
  const comment = text.trim();
  return comment ? { rating, comment } : { rating };
}

export function commentFields(kind: SubjectKind, text = ''): RecordPatch {
  const comment = text.trim();
  if (!comment) throw new CliArgumentError(`短评内容不能为空。单条模式：douban ${kind === 'book' ? 'book ' : ''}comment <id> "短评"`);
  return { comment };
}

export function readTextBatch(file: string, kind: SubjectKind, shared: RecordPatch, format: 'id' | 'rate' | 'comment' = 'id') {
  return parseBatch(readInputText(file).split(/\r\n?|\n/), '行', line => {
    if (!line.trim() || line.trimStart().startsWith('#')) return;
    // Split before trimming: a leading or consecutive tab is an empty field.
    const index = line.search(/[,\t]/);
    if (format === 'id') {
      if (index >= 0) throw new CliArgumentError('每行只能填写一个条目');
      return { ref: parseSubjectRef(kind, line), patch: shared };
    }
    if (index <= 0) {
      const fields = format === 'rate' ? '<id>,<score>' : '<id>,<comment>';
      throw new CliArgumentError(`批量文件格式错误，应为 ${fields}`);
    }
    const ref = parseSubjectRef(kind, line.slice(0, index));
    const rest = line.slice(index + 1);
    if (format === 'comment') return { ref, patch: { ...shared, ...commentFields(kind, rest) } };
    const split = rest.search(/[,\t]/);
    const fields = split < 0 ? ratingFields(rest) : ratingFields(rest.slice(0, split), rest.slice(split + 1));
    return { ref, patch: { ...shared, ...fields } };
  });
}

const keys = new Set(['id', 'isbn', 'status', 'score', 'comment', 'tags', 'private']);

export function readEditFile(file: string, kind: SubjectKind, visibility?: boolean) {
  const statuses = STATUS_KEYS[kind];
  return parseBatch(readJsonArray(file), '条', row => {
    if (!isRecord(row) || Object.keys(row).some(key => !keys.has(key))) throw new CliArgumentError('条目格式错误或包含未知字段');
    if (('id' in row) === ('isbn' in row)) throw new CliArgumentError('请指定一个 ID 或图书 ISBN');
    const input = 'id' in row ? row.id : row.isbn;
    if (typeof input !== 'string' && !Number.isSafeInteger(input)) throw new CliArgumentError('无效 ID 或 ISBN');
    const ref = parseSubjectRef(kind, String(input));
    if (('isbn' in row) !== ('isbn' in ref)) throw new CliArgumentError('请检查 id 和 isbn 字段');
    const status = row.status === statuses.collect ? 'collect' : row.status === statuses.do ? 'do' : row.status === 'wish' ? 'wish' : undefined;
    if (!status) throw new CliArgumentError(`status 仅支持 ${Object.values(statuses).join('、')}`);
    const patch: RecordPatch = { status };
    if ('score' in row) {
      if (row.score !== null && typeof row.score !== 'number') throw new CliArgumentError('score 必须为 1–5 的整数，或用 null 清除');
      patch.rating = row.score;
    }
    if ('comment' in row) {
      if (typeof row.comment !== 'string') throw new CliArgumentError('comment 必须是字符串');
      patch.comment = row.comment;
    }
    if ('tags' in row) {
      if (!Array.isArray(row.tags) || !row.tags.every(tag => typeof tag === 'string')) throw new CliArgumentError('tags 必须是字符串数组');
      patch.tags = row.tags;
    }
    if ('private' in row) {
      if (typeof row.private !== 'boolean') throw new CliArgumentError('private 必须是布尔值');
      if (visibility !== undefined && visibility !== row.private) throw new CliArgumentError('可见性与命令行选项冲突');
      patch.private = row.private;
    } else if (visibility !== undefined) patch.private = visibility;
    return { ref, patch };
  });
}
