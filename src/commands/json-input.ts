import { isUtf8 } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { CliArgumentError } from '../utils/error.js';

export function readInputText(file: string | number): string {
  const bytes = readFileSync(file);
  if (!isUtf8(bytes)) throw new CliArgumentError('输入文件必须是 UTF-8 文本');
  return bytes.toString('utf8').replace(/^\uFEFF/, '');
}

/** Stdin is data, never a fallback for interactive confirmation. */
export function readJsonArray(file: string): unknown[] {
  if (file === '-' && process.stdin.isTTY) throw new CliArgumentError('--file - 需要通过管道传入 JSON 数组');
  let data: unknown;
  try {
    data = JSON.parse(readInputText(file === '-' ? 0 : file));
  } catch (error) {
    if (error instanceof SyntaxError) throw new CliArgumentError('输入不是有效的 JSON');
    throw error;
  }
  if (!Array.isArray(data) || !data.length) throw new CliArgumentError('请输入非空 JSON 数组');
  return data;
}
