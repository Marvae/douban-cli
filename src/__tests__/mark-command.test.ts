import { readFileSync, writeFileSync } from 'node:fs';
import { tempDir } from './temp-dir.ts';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';

const mocks = vi.hoisted(() => ({
  ensureAuth: vi.fn(),
  editSubjectRecord: vi.fn(),
  getSubjectRecord: vi.fn(),
  removeSubjectRecord: vi.fn(),
  resolveBookIdByIsbn: vi.fn(),
  searchBooks: vi.fn(),
  searchMovies: vi.fn(),
  getSubjectTitle: vi.fn(),
  canPrompt: vi.fn(),
  ask: vi.fn()
}));

vi.mock('../auth/index.js', () => ({
  ensureAuth: mocks.ensureAuth,
  getOptionalSessionCookies: vi.fn(async () => undefined)
}));
vi.mock('../api/book.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/book.ts')>()),
  resolveBookIdByIsbn: mocks.resolveBookIdByIsbn,
  searchBooks: mocks.searchBooks
}));
vi.mock('../api/search.js', () => ({ searchMovies: mocks.searchMovies }));
vi.mock('../api/subject.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/subject.ts')>()),
  getSubjectTitle: mocks.getSubjectTitle
}));
vi.mock('../ui/prompt.js', () => ({ canPrompt: mocks.canPrompt, ask: mocks.ask }));
vi.mock('../api/record.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api/record.ts')>(),
  editSubjectRecord: mocks.editSubjectRecord,
  getSubjectRecord: mocks.getSubjectRecord,
  removeSubjectRecord: mocks.removeSubjectRecord
}));
vi.mock('../ui/spinner.js', () => ({
  withSpinner: vi.fn(async (_message: string, task: () => Promise<unknown>) => task())
}));

import { registerMarkCommands } from '../commands/mark.ts';
import { HttpRequestError } from '../api/http/errors.ts';

const originalArgv = process.argv;

function createProgram(): Command {
  const program = new Command();
  program.exitOverride();
  registerMarkCommands(program, program.command('book'));
  return program;
}

afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = undefined;
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('mark commands', () => {
  it.each([
    ['mark', '1292052', '--wish', '--file', 'items.txt'],
    ['rate', '1292052', '值得重看', '--score', '5', '--file', 'ratings.txt'],
    ['comment', '1292052', 'good', '--file', 'comments.txt'],
    ['unmark', '1292052', '--file', 'items.txt'],
    ['book', 'mark', '2567698', '--read', '--file', 'items.txt']
  ])('rejects mixed inline and batch input for %s', async (...args) => {
    process.argv = ['node', 'douban', ...args, '--json'];
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await createProgram().parseAsync(process.argv);

    expect(process.exitCode).toBe(1);
    expect(JSON.parse(String(stderr.mock.calls[0]?.[0])).error.message)
      .toContain('--file 不能与单条模式参数同时使用');
    expect(mocks.ensureAuth).not.toHaveBeenCalled();
  });

  it('does not turn a pasted link into an unattended write', async () => {
    process.argv = ['node', 'douban', 'unmark', 'https://movie.douban.com/subject/123/', '--json'];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await createProgram().parseAsync(process.argv);
    expect(process.exitCode).toBe(1);
    expect(mocks.ensureAuth).not.toHaveBeenCalled();
    expect(mocks.removeSubjectRecord).not.toHaveBeenCalled();
  });

  describe('choosing the subject', () => {
    const record = (id: string, status: string) => ({ kind: 'movie', id, url: '', status, rating: null, tags: [], private: false, comment: '' });
    const batchFile = (contents: string) => {
      const file = path.join(tempDir(), 'items.txt');
      writeFileSync(file, contents);
      return file;
    };
    const run = async (args: string[], json = true) => {
      process.argv = ['node', 'douban', ...args, ...(json ? ['--json'] : [])];
      await createProgram().parseAsync(process.argv);
    };

    function setUp(): void {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mocks.ensureAuth.mockResolvedValue({ accountName: 'Test', accountId: '123', cookies: 'dbcl2=x', ck: 'ck' });
      mocks.ask.mockReset().mockRejectedValue(new Error('Unexpected prompt'));
      mocks.getSubjectRecord.mockImplementation(async (kind: string, id: string) => ({ ...record(id, 'none'), kind }));
      mocks.getSubjectTitle.mockResolvedValue('某个条目');
      mocks.editSubjectRecord.mockImplementation(async (_kind: string, id: string) => (
        { before: record(id, 'none'), after: record(id, 'collect'), changed: true, dryRun: true }
      ));
    }

    it('resolves book ISBNs exactly, inline and in batch files', async () => {
      setUp();
      mocks.resolveBookIdByIsbn.mockResolvedValue('34800934');

      await run(['book', 'mark', '978-7-5442-6950-6', '--read', '--dry-run']);
      await run(['book', 'mark', '--file', batchFile('978 7 5442 6950 6\n2567698\n'), '--read', '--dry-run', '--delay', '0']);

      expect(mocks.resolveBookIdByIsbn.mock.calls.map(([isbn]) => isbn)).toEqual(['9787544269506', '9787544269506']);
      expect(mocks.editSubjectRecord.mock.calls.map(([kind, id]) => [kind, id]))
        .toEqual([['book', '34800934'], ['book', '34800934'], ['book', '2567698']]);
    });

    it.each(['978 7 5442 6950 7', '2567698,another-id'])('rejects the entire removal batch on an invalid reference: %s', async bad => {
      setUp();
      await run(['book', 'unmark', '--file', batchFile(`2567698\n${bad}`)]);
      expect(process.exitCode).toBe(1);
      expect(mocks.ensureAuth).not.toHaveBeenCalled();
      expect(mocks.removeSubjectRecord).not.toHaveBeenCalled();
    });

    it('does not treat a year-like title as permission to modify a numeric ID', async () => {
      setUp();
      mocks.searchBooks.mockResolvedValue([{ id: '1234567', title: '1984' }]);
      await run(['book', 'mark', '1984', '--read']);
      expect(mocks.searchBooks).toHaveBeenCalled();
      expect(mocks.editSubjectRecord).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    });

    it('writes a searched title only after confirmation in a terminal; a dry run just previews it', async () => {
      setUp();
      mocks.searchMovies.mockResolvedValue([{ id: '3001114', title: '沙丘' }]);

      mocks.canPrompt.mockReturnValue(false);
      await run(['mark', '沙丘', '--wish']);
      expect(process.exitCode).toBe(1);
      expect(String(vi.mocked(console.error).mock.calls[0]?.[0])).toContain('请改用 ID');
      expect(mocks.editSubjectRecord).not.toHaveBeenCalled();

      process.exitCode = undefined;
      await run(['mark', '沙丘', '--wish', '--dry-run']);
      expect(mocks.editSubjectRecord).toHaveBeenCalledWith('movie', '3001114', expect.anything(), 'dbcl2=x', expect.objectContaining({ dryRun: true }));

      mocks.editSubjectRecord.mockClear();
      mocks.canPrompt.mockReturnValue(true);
      mocks.ask.mockResolvedValue('n');
      await run(['mark', '沙丘', '--wish']);
      expect(process.exitCode).toBe(1);
      expect(mocks.ask).not.toHaveBeenCalled();
      expect(mocks.editSubjectRecord).not.toHaveBeenCalled();

      process.exitCode = undefined;
      await run(['mark', '沙丘', '--wish'], false);
      expect(mocks.getSubjectRecord).toHaveBeenCalledOnce();
      expect(mocks.ask).toHaveBeenCalledOnce();
      expect(mocks.editSubjectRecord).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    });

    const editions = [
      { id: '2567698', title: '三体', meta: '2008' },
      { id: '6414884', title: '三体', meta: '2016' }
    ];

    it('returns AMBIGUOUS in JSON mode even in a terminal instead of picking a default edition', async () => {
      setUp();
      mocks.searchBooks.mockResolvedValue(editions);
      mocks.canPrompt.mockReturnValue(true);
      mocks.ask.mockResolvedValue('');

      await run(['book', 'mark', '三体', '--read']);

      expect(process.exitCode).toBe(1);
      const payload = JSON.parse(String(vi.mocked(console.error).mock.calls[0]?.[0]));
      expect(payload.error.code).toBe('AMBIGUOUS');
      expect(payload.error.matches).toMatchObject(editions);
      expect(payload.error.suggestion).not.toMatch(/2567698|6414884/);
      expect(mocks.ask).not.toHaveBeenCalled();
      expect(mocks.editSubjectRecord).not.toHaveBeenCalled();
    });

    it('requires an explicit edition and then a separate review before submission', async () => {
      setUp();
      mocks.searchBooks.mockResolvedValue(editions);
      mocks.canPrompt.mockReturnValue(true);
      mocks.ask.mockResolvedValueOnce('').mockResolvedValueOnce('2').mockResolvedValueOnce('');

      await run(['book', 'mark', '三体', '--read'], false);

      expect(mocks.ask).toHaveBeenCalledTimes(3);
      expect(mocks.editSubjectRecord.mock.calls.map(([, id]) => id)).toEqual(['6414884']);
    });

    it('edits a mixed batch locally, skips an item and sends only the approved private draft', async () => {
      setUp();
      mocks.canPrompt.mockReturnValue(true);
      const file = batchFile(JSON.stringify([
        { id: '100', status: 'watched', score: 3 },
        { id: '200', status: 'watching', score: 2, comment: '追剧中' }
      ]));
      for (const answer of ['-1', '2', '2', '4', '', '']) mocks.ask.mockResolvedValueOnce(answer);
      const receipt = file + '.receipt';
      await run(['edit', '--file', file, '--delay', '0', '--receipt', receipt], false);
      expect(mocks.getSubjectRecord).toHaveBeenCalledTimes(2);
      const report = readFileSync(receipt, 'utf8');
      expect(report).not.toContain('追剧中');
      expect(JSON.parse(report)).toMatchObject({ completed: 1, items: [{ status: 'skipped' }, { status: 'verified' }] });
      expect(mocks.editSubjectRecord).toHaveBeenCalledOnce();
      expect(mocks.editSubjectRecord).toHaveBeenCalledWith('movie', '200', {
        status: 'do', rating: 4, comment: '追剧中', private: true
      }, 'dbcl2=x', expect.objectContaining({ expectedBefore: record('200', 'none') }));
    });

    it('stops a confirmed batch on a read-back failure without retrying or touching later entries', async () => {
      setUp();
      mocks.canPrompt.mockReturnValue(true);
      mocks.ask.mockResolvedValueOnce('');
      mocks.editSubjectRecord.mockRejectedValueOnce(new Error('read-back mismatch'));
      const file = batchFile('[{"id":"100","status":"watched"},{"id":"200","status":"wish"}]');
      const receipt = file + '.receipt';
      const remaining = file + '.remaining';
      await run(['edit', '--file', file, '--delay', '0', '--receipt', receipt, '--remaining', remaining], false);
      expect(process.exitCode).toBe(1);
      expect(JSON.parse(readFileSync(receipt, 'utf8'))).toMatchObject({
        status: 'stopped', items: [{ id: '100', status: 'needs_check' }, { id: '200', status: 'not_attempted' }]
      });
      expect(JSON.parse(readFileSync(remaining, 'utf8'))).toEqual([{ id: '200', status: 'wish', private: true }]);
      expect(mocks.editSubjectRecord.mock.calls.map(([, id]) => id)).toEqual(['100']);
      expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain('200');
    });

    it('does not overwrite the input or submit when the requested receipt path is already occupied', async () => {
      setUp();
      mocks.canPrompt.mockReturnValue(true);
      const data = '[{"id":"100","status":"watched"}]';
      const file = batchFile(data);
      await run(['edit', '--file', file, '--receipt', file], false);
      expect(process.exitCode).toBe(1);
      expect(readFileSync(file, 'utf8')).toBe(data);
      expect(mocks.ensureAuth).not.toHaveBeenCalled();
    });

    it('does not commit a public edit or removal on Enter', async () => {
      setUp();
      mocks.canPrompt.mockReturnValue(true);
      mocks.getSubjectRecord.mockResolvedValue(record('100', 'collect'));
      for (const answer of ['', 'q', '', 'q']) mocks.ask.mockResolvedValueOnce(answer);
      await run(['rate', '100', '--score', '3'], false);
      await run(['unmark', '100'], false);
      expect(mocks.ask).toHaveBeenCalledTimes(4);
      expect(mocks.editSubjectRecord).not.toHaveBeenCalled();
      expect(mocks.removeSubjectRecord).not.toHaveBeenCalled();
    });

    it('refuses redirected interactive edits and rejects conflicting visibility before loading any record', async () => {
      setUp();
      const file = batchFile('[{"id":"123","status":"watched","private":false}]');
      mocks.canPrompt.mockReturnValue(false);
      await run(['edit', '--file', file], false);
      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;
      await run(['edit', '--file', file, '--private', '--dry-run']);
      expect(process.exitCode).toBe(1);
      expect(mocks.ensureAuth).not.toHaveBeenCalled();
    });

    it.each([
      ['mark', '1292052\nprivate draft', '--wish'],
      ['rate', '1292052,4\n3001114\t\t5'],
      ['comment', '1292052,ok\n\t3001114\tprivate draft'],
      ['comment', `1292052,ok\n3001114,${'字'.repeat(351)}`]
    ])('rejects a bad later row before any request without echoing its contents: %s', async (command, lines, ...flags) => {
      setUp();
      await run([command, '--file', batchFile(`# header\n${lines}`), ...flags]);
      expect(process.exitCode).toBe(1);
      const error = JSON.parse(vi.mocked(console.error).mock.calls[0][0]).error;
      expect(error.message).toContain('第 3 行');
      expect(error.message).not.toContain('private draft');
      expect(mocks.ensureAuth).not.toHaveBeenCalled();
      expect(mocks.searchMovies).not.toHaveBeenCalled();
    });

    it('rates with an optional comment in one write, and keeps the comment off the patch when omitted', async () => {
      setUp();

      await run(['rate', '1292052', '值得重看', '--score', '5', '--dry-run']);
      expect(mocks.editSubjectRecord.mock.calls[0]?.[2]).toEqual({
        status: 'collect', rating: 5, comment: '值得重看'
      });

      await run(['rate', '1292052', '--score', '5', '--dry-run']);
      expect(mocks.editSubjectRecord).toHaveBeenCalledTimes(2);
      expect(mocks.editSubjectRecord.mock.calls[1][2]).toEqual({ status: 'collect', rating: 5 });
    });

    it('previews a private in-progress rating and comment together without marking the work finished', async () => {
      setUp();
      await run(['rate', '123', '还在追', '--score', '3', '--watching', '--private', '--dry-run']);
      expect(mocks.editSubjectRecord).toHaveBeenCalledOnce();
      expect(mocks.editSubjectRecord).toHaveBeenCalledWith('movie', '123', {
        status: 'do', rating: 3, comment: '还在追', private: true
      }, 'dbcl2=x', expect.objectContaining({ dryRun: true }));
    });

    it('stops before writing when the title request is rate limited', async () => {
      setUp();
      mocks.getSubjectTitle.mockRejectedValueOnce(new HttpRequestError('busy', { code: 'HTTP_STATUS', status: 429, url: '' }));
      await run(['mark', '--wish', '--file', batchFile('1000001\n1000002\n'), '--delay', '0']);
      expect(mocks.editSubjectRecord).not.toHaveBeenCalled();
      expect(mocks.getSubjectTitle).toHaveBeenCalledOnce();
      expect(JSON.parse(vi.mocked(console.log).mock.calls[0][0])).toMatchObject([
        { ok: false, code: 'RATE_LIMITED' }, { ok: false, attempted: false }
      ]);
    });

    it('reads an optional comment from a rate batch file', async () => {
      setUp();

      await run(['rate', '--file', batchFile('1292052,5,值得重看\n3001114,4\n'), '--dry-run', '--delay', '0']);

      expect(mocks.editSubjectRecord.mock.calls.map(([, id, patch]) => [id, patch])).toEqual([
        ['1292052', { status: 'collect', rating: 5, comment: '值得重看' }],
        ['3001114', { status: 'collect', rating: 4 }]
      ]);
    });
  });
});
