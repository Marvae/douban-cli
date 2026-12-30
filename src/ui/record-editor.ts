import { applyRecordPatch, sameRecord, type RecordPatch, type SubjectRecord } from '../api/record.js';
import { ask } from './prompt.js';
import { formatStars, STATUS_LABELS, subjectLabel } from './output.js';

export interface RecordDraft {
  title?: string;
  before: SubjectRecord;
  after: SubjectRecord;
  skipped?: boolean;
}

// A title or comment must not be able to redraw the confirmation prompt.
function plain(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
}

function label(draft: RecordDraft): string {
  return subjectLabel(draft.before.id, plain(draft.title ?? ''));
}

export function describeRecord(record: SubjectRecord): string {
  const status = STATUS_LABELS[record.kind][record.status];
  if (record.status === 'none') return status;
  return [status, formatStars(record.rating), record.private ? '仅自己可见' : '公开',
    record.tags.length ? `标签：${plain(record.tags.join(' '))}` : '',
    record.comment ? `“${plain(record.comment)}”` : ''].filter(Boolean).join(' · ');
}

async function chooseStatus(kind: SubjectRecord['kind']): Promise<RecordPatch['status']> {
  const labels = STATUS_LABELS[kind];
  const choices = ['wish', 'do', 'collect'] as const;
  const options = choices.map((key, i) => `${i + 1} ${labels[key]}`).join('  ');
  for (;;) {
    const value = await ask(`${options}（想看/想读会清除评分，回车返回）：`);
    if (!value || value.toLowerCase() === 'q') return undefined;
    if (/^[1-3]$/.test(value)) return choices[Number(value) - 1];
  }
}

async function edit(draft: RecordDraft): Promise<boolean> {
  for (;;) {
    const current = draft.after;
    console.log(`\n编辑 ${label(draft)}\n  ${describeRecord(current)}`);
    const key = (await ask('1 状态  2 评分  3 短评  4 标签  5 可见性  ·  回车返回预览  q 取消全部：')).toLowerCase();
    if (!key) return true;
    if (key === 'q') return false;
    const patch: RecordPatch = {};
    if (key === '1') {
      patch.status = await chooseStatus(current.kind);
      if (!patch.status) continue;
    } else if (key === '2') {
      const score = await ask('评分 1–5，0 清除，回车保留：');
      if (!score) continue;
      if (!/^[0-5]$/.test(score)) { console.error('请输入 0–5 的整数'); continue; }
      patch.rating = Number(score) || null;
    } else if (key === '3' || key === '4') {
      const text = await ask(`${key === '3' ? '短评' : '标签（逗号或空格分隔）'}，- 清除，回车保留：`);
      if (!text) continue;
      if (key === '3') patch.comment = text === '-' ? '' : text;
      else patch.tags = text === '-' ? [] : text.split(/[,，\s]+/).filter(Boolean);
    } else if (key === '5') {
      const value = await ask('1 仅自己可见  2 公开  回车保留：');
      if (value !== '1' && value !== '2') continue;
      patch.private = value === '1';
    } else {
      console.error('请输入字段编号 1–5');
      continue;
    }
    try {
      draft.after = applyRecordPatch(current, patch);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
    }
  }
}

/** No I/O with Douban while the user edits or reviews the drafts. */
export async function reviewRecords(drafts: RecordDraft[], account: string, startEditing: boolean): Promise<RecordDraft[]> {
  try {
    return await review(drafts, account, startEditing);
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError')) throw error;
    process.exitCode = 130;
    console.error();
    return [];
  }
}

async function review(drafts: RecordDraft[], account: string, startEditing: boolean): Promise<RecordDraft[]> {
  const single = drafts[0];
  if (startEditing) {
    if (single.after.status === 'none') {
      console.log(`\n${label(single)} · 尚未标记，请选择状态`);
      const status = await chooseStatus(single.before.kind);
      if (!status) return [];
      single.after = applyRecordPatch(single.after, { status, private: single.after.private });
    }
    if (!await edit(single)) return [];
  }
  const removing = drafts.every(draft => draft.after.status === 'none');
  for (;;) {
    const pending = drafts.filter(draft => !draft.skipped && !sameRecord(draft.before, draft.after));
    const risky = pending.some(draft => !draft.after.private || draft.after.status === 'none');
    console.log(`\n豆瓣 · ${plain(account)} · 待${removing ? '取消标记' : '提交'} ${pending.length} 条 · 不发广播\n`);
    drafts.forEach((draft, i) => {
      const { before, after, skipped } = draft;
      const summary = skipped ? '已跳过' : sameRecord(before, after) ? `无变化 · ${describeRecord(before)}`
        : `${describeRecord(before)} → ${removing ? '取消标记并删除评分、短评和标签' : describeRecord(after)}`;
      console.log(`  ${i + 1}. ${label(draft)}  ${summary}`);
    });
    const action = !pending.length ? '回车退出' : risky
      ? `输入 y 确认${removing ? '删除' : '提交（含公开记录）'}` : `回车提交 ${pending.length} 条私密记录`;
    const input = (await ask(`\n${action}  ·  ${removing ? '' : '编号编辑  '}-编号跳过/恢复  q 取消：`)).toLowerCase();
    if (input === 'q' || input === 'n' || (!input && !pending.length)) return [];
    if (pending.length && input === (risky ? 'y' : '')) return pending;
    const match = /^(-?)([1-9]\d*)$/.exec(input);
    const draft = match && drafts[Number(match[2]) - 1];
    if (!match || !draft || (!match[1] && removing)) {
      console.error('没有提交，请按提示操作。');
      continue;
    }
    if (match[1]) draft.skipped = !draft.skipped;
    else if (draft.skipped) console.error('该项已跳过，请先用 -编号 恢复。');
    else if (!await edit(draft)) return [];
  }
}
