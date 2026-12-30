import { accessSync, constants, lstatSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { RecordDraft } from '../ui/record-editor.js';
import { sameRecord } from '../api/record.js';
import { STATUS_KEYS } from './edit-file.js';
import { CliArgumentError, type CliErrorCode } from '../utils/error.js';

export interface ReviewOutput {
  receipt?: string;
  remaining?: string;
}

export function validateReviewOutput(options: ReviewOutput): void {
  const paths = new Set<string>();
  for (const path of [options.receipt, options.remaining]) {
    if (path === undefined) continue;
    if (!path.trim() || path === '-' || paths.has(resolve(path))) throw new CliArgumentError('回执和剩余草稿须使用不同的新文件路径');
    paths.add(resolve(path));
    try {
      lstatSync(path);
      throw new CliArgumentError(`输出文件已存在，不覆盖：${path}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    accessSync(dirname(path), constants.W_OK);
  }
}

function save(path: string, data: unknown): void {
  try {
    writeFileSync(path, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  } catch {
    // The remote changes have already happened. Never turn a local I/O error into a retry.
    console.error(`无法保存 ${path}。请先核对已提交的记录，不要重新执行整批。`);
    process.exitCode = 1;
  }
}

function remainingItem({ before, after }: RecordDraft) {
  const status = after.status === 'none' ? undefined : STATUS_KEYS[after.kind][after.status];
  return {
    id: after.id, status, private: after.private,
    ...(before.rating !== after.rating && { score: after.rating }),
    ...(before.comment !== after.comment && { comment: after.comment }),
    ...(before.tags !== after.tags && { tags: after.tags })
  };
}

/** Receipts never include titles, account details, comments or tags. A failed
 * write may have reached Douban: only offer to resume entries never attempted. */
export function finishReview(options: ReviewOutput, drafts: RecordDraft[], confirmed: RecordDraft[],
  completed: number, failure?: CliErrorCode): void {
  const remaining = failure ? confirmed.slice(completed + 1) : [];
  if (options.remaining && remaining.length) save(options.remaining, remaining.map(remainingItem));
  if (!options.receipt) return;
  const saved = new Set(confirmed.slice(0, completed));
  const items = drafts.map(draft => {
    const id = draft.before.id;
    if (draft.skipped) return { id, status: 'skipped' };
    if (sameRecord(draft.before, draft.after)) return { id, status: 'unchanged' };
    if (saved.has(draft)) return { id, status: 'verified' };
    if (failure && confirmed[completed] === draft) return { id, status: 'needs_check', code: failure };
    return { id, status: failure ? 'not_attempted' : 'cancelled' };
  });
  const status = failure ? 'stopped' : completed ? 'completed'
    : items.some(item => item.status === 'cancelled') ? 'cancelled' : 'no_changes';
  save(options.receipt, { version: 1, kind: drafts[0].before.kind, status, completed, items });
}
