import { readJsonArray } from './json-input.js';
import { isRecord } from '../api/common.js';
import type { RecordPatch } from '../api/record.js';
import type { SubjectKind } from '../api/subject.js';
import { CliArgumentError } from '../utils/error.js';
import { parseSubjectRef } from './resolve.js';

export const STATUS_KEYS = {
  movie: { wish: 'wish', collect: 'watched', do: 'watching' },
  book: { wish: 'wish', collect: 'read', do: 'reading' }
} as const;

const keys = new Set(['id', 'isbn', 'status', 'score', 'comment', 'tags', 'private']);

/** Parse the entire batch before resolving any ISBN or contacting Douban. */
export function readEditFile(file: string, kind: SubjectKind, visibility?: boolean) {
  const data = readJsonArray(file);
  const statuses = STATUS_KEYS[kind];
  const seen = new Set<string>();
  return data.map((row: unknown, index) => {
    const invalid = (message: string) => new CliArgumentError(`第 ${index + 1} 条：${message}`);
    if (!isRecord(row) || Object.keys(row).some(key => !keys.has(key))) throw invalid('条目格式错误或包含未知字段');
    if (('id' in row) === ('isbn' in row)) throw invalid('请指定一个 ID 或图书 ISBN');
    const input = 'id' in row ? row.id : row.isbn;
    if (typeof input !== 'string' && !Number.isSafeInteger(input)) throw invalid('无效 ID 或 ISBN');
    const ref = parseSubjectRef(kind, String(input));
    if (('isbn' in row) !== ('isbn' in ref)) throw invalid('请检查 id 和 isbn 字段');
    const key = 'id' in ref ? ref.id : ref.isbn;
    if (seen.has(key)) throw invalid(`重复条目 ${key}`);
    seen.add(key);
    const status = row.status === statuses.collect ? 'collect' : row.status === statuses.do ? 'do' : row.status === 'wish' ? 'wish' : undefined;
    if (!status) throw invalid(`status 仅支持 ${Object.values(statuses).join('、')}`);
    const patch: RecordPatch = { status };
    if ('score' in row) {
      if (row.score !== null && (typeof row.score !== 'number' || !Number.isInteger(row.score) || row.score < 1 || row.score > 5)) throw invalid('score 必须为 1–5 的整数，或用 null 清除');
      if (status === 'wish' && row.score !== null) throw invalid('想看/想读不能评分');
      patch.rating = row.score;
    }
    if ('comment' in row) {
      if (typeof row.comment !== 'string') throw invalid('comment 必须是字符串');
      patch.comment = row.comment;
    }
    if ('tags' in row) {
      if (!Array.isArray(row.tags) || !row.tags.every(tag => typeof tag === 'string' && tag && !/\s/.test(tag))) throw invalid('tags 必须是非空白标签的数组');
      patch.tags = row.tags;
    }
    if ('private' in row) {
      if (typeof row.private !== 'boolean') throw invalid('private 必须是布尔值');
      if (visibility !== undefined && visibility !== row.private) throw invalid('可见性与命令行选项冲突');
      patch.private = row.private;
    } else if (visibility !== undefined) patch.private = visibility;
    return { ref, patch };
  });
}
