import { afterEach, expect, it, vi } from 'vitest';
import { HttpRequestError } from '../api/http/errors.ts';
import { createErrorPayload, handleProgramError } from '../utils/error.ts';

const originalArgv = process.argv;
afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

it.each([
  [Object.assign(new Error('request failed'), { code: 'HTTP_STATUS', status: 404 }), 'NOT_FOUND'],
  [Object.assign(new Error('HTTP 403'), { code: 'HTTP_STATUS', status: 403 }), 'HTTP_ERROR'],
  [new Error('未找到可验证的豆瓣登录态', { cause: new HttpRequestError('failed', { code: 'NETWORK', url: '' }) }), 'NETWORK_ERROR']
] as const)('classifies %s as %s, preferring transport metadata', (error, expected) => {
  expect(createErrorPayload(error, { command: 'test' }).error.code).toBe(expected);
});

it('exposes nested challenges without leaking response contents', () => {
  const cause = new HttpRequestError('blocked', { code: 'CHALLENGE', status: 403, url: '', responseSnippet: 'private' });
  const { error } = createErrorPayload(new Error('failed', { cause }), { command: 'me' });
  expect(error).toMatchObject({ code: 'HTTP_ERROR', reason: 'CHALLENGE', httpStatus: 403 });
  expect(JSON.stringify(error)).not.toContain('private');
});

const header = 'bid=tracking-value; dbcl2=example-account; ck=example-csrf';

it.each([
  [['--cookie-stdin=' + header], `error: unknown option '--cookie-stdin=${header}'`],
  [['--cookie', header], `error: invalid value after '--cookie': ${header}`]
] as const)('redacts sensitive arguments echoed by Commander: %j', (args, message) => {
  process.argv = ['node', 'douban', 'login', ...args, '--json'];
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  handleProgramError(Object.assign(new Error(message), { code: 'commander.unknownOption', exitCode: 1 }));
  const output = stderr.mock.calls[0][0];
  expect(JSON.parse(output).error.message).toContain('[REDACTED]');
  expect(output).not.toMatch(/tracking-value|example-account|example-csrf/);
});

it('redacts sensitive arguments reused in targets or suggestions', () => {
  const value = `Cookie: ${header}`;
  process.argv = ['node', 'douban', 'search', value, '--json'];
  const { error } = createErrorPayload(new Error('查询失败'), { command: 'search', target: value, suggestion: `重试 ${value}` });
  expect(error).toMatchObject({ target: '[REDACTED]', suggestion: '重试 [REDACTED]' });
  expect(JSON.stringify(error)).not.toMatch(/tracking-value|example-account|example-csrf/);
});
