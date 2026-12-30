import { resolveBookIdByIsbn } from '../api/book.js';
import { getSubjectTitle, type SubjectKind } from '../api/subject.js';
import {
  applyRecordPatch, editSubjectRecord, getSubjectRecord, removeSubjectRecord,
  type RecordPatch, type SubjectRecord
} from '../api/record.js';
import type { VerifiedAuthSession } from '../auth/index.js';
import { subjectLabel } from '../ui/output.js';
import { reviewRecords, type RecordDraft } from '../ui/record-editor.js';
import { withSpinner } from '../ui/spinner.js';
import { CliArgumentError, createErrorPayload } from '../utils/error.js';
import { finishReview, type ReviewOutput } from './review-output.js';
import { sleep } from '../utils/timing.js';

export type Operation = 'patch' | 'comment' | 'remove' | 'editor';
export interface WriteTarget {
  ref: { id?: string; isbn?: string };
  title?: string;
}
export interface WriteItem extends WriteTarget {
  patch: RecordPatch;
}

export function commentPatch(before: SubjectRecord, patch: RecordPatch): RecordPatch {
  return before.status === 'none' ? { ...patch, status: 'collect' } : patch;
}

export function nextDelayMs(index: number, total: number, delaySeconds: number): number {
  if (index >= total - 1) return 0;
  if (Number.isFinite(delaySeconds)) return Math.round(delaySeconds * 1000);
  return Math.round((1 + Math.random()) * 1000);
}

function preview(before: SubjectRecord, patch: RecordPatch, operation: Operation): SubjectRecord {
  if (operation === 'remove') return { ...before, status: 'none', rating: null, comment: '', tags: [], private: false };
  if (operation === 'editor' && before.status === 'none') {
    return { ...before, tags: patch.tags ?? before.tags, private: patch.private ?? true };
  }
  return applyRecordPatch(before, operation === 'comment' ? commentPatch(before, patch) : patch);
}

/** Finish the entire read phase before allowing any change to be confirmed. */
export async function runReview(items: WriteItem[], kind: SubjectKind, operation: Operation,
  auth: VerifiedAuthSession, delaySeconds: number, output: ReviewOutput): Promise<void> {
  const drafts: RecordDraft[] = [];
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    const id = item.ref.id ?? await resolveBookIdByIsbn(item.ref.isbn!);
    if (seen.has(id)) throw new CliArgumentError(`条目 ${id} 重复，请合并后再预览`);
    seen.add(id);
    const [before, title] = await withSpinner(`正在读取 ${index + 1}/${items.length}…`, () => Promise.all([
      getSubjectRecord(kind, id, auth.cookies), item.title ?? getSubjectTitle(kind, id)
    ]));
    drafts.push({ title, before, after: preview(before, item.patch, operation) });
    const delay = nextDelayMs(index, items.length, delaySeconds);
    if (delay) await sleep(delay);
  }
  const confirmed = await reviewRecords(drafts, `${auth.accountName} (${auth.accountId})`, operation === 'editor');
  if (!confirmed.length) {
    finishReview(output, drafts, confirmed, 0);
    console.log('未提交任何修改。');
    return;
  }
  for (const [index, { before, after, title }] of confirmed.entries()) {
    const label = subjectLabel(before.id, title);
    const options = { ck: auth.ck, expectedBefore: before };
    try {
      await withSpinner(`正在提交 ${index + 1}/${confirmed.length} ${label}…`, async () => {
        if (operation === 'remove') return removeSubjectRecord(kind, before.id, auth.cookies, options);
        if (after.status === 'none') throw new CliArgumentError('请选择状态后再提交');
        const patch: RecordPatch = { status: after.status, private: after.private };
        if (before.rating !== after.rating) patch.rating = after.rating;
        if (before.comment !== after.comment) patch.comment = after.comment;
        if (before.tags !== after.tags) patch.tags = after.tags;
        return editSubjectRecord(kind, before.id, patch, auth.cookies, options);
      });
    } catch (error) {
      finishReview(output, drafts, confirmed, index, createErrorPayload(error, { command: 'edit' }).error.code);
      const remaining = confirmed.slice(index + 1).map(draft => draft.before.id);
      console.error(`已停止。请核对 ${label}；已完成 ${index} 条${remaining.length ? `，未尝试：${remaining.join('、')}` : ''}`);
      throw error;
    }
    const delay = nextDelayMs(index, confirmed.length, delaySeconds);
    if (delay) await sleep(delay);
  }
  finishReview(output, drafts, confirmed, confirmed.length);
  const skipped = drafts.filter(draft => draft.skipped).length;
  console.log(`✓ 已${operation === 'remove' ? '取消标记' : '保存'} ${confirmed.length} 条${skipped ? `，跳过 ${skipped} 条` : ''}。`);
}
