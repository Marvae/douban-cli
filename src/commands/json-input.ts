import { readFileSync } from 'node:fs';
import { CliArgumentError } from '../utils/error.js';

/** Stdin is data, never a fallback for interactive confirmation. */
export function readJsonArray(file: string): unknown[] {
  if (file === '-' && process.stdin.isTTY) throw new CliArgumentError('--file - 需要通过管道传入 JSON 数组');
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) throw new CliArgumentError('输入不是有效的 JSON');
    throw error;
  }
  if (!Array.isArray(data) || !data.length) throw new CliArgumentError('请输入非空 JSON 数组');
  return data;
}
