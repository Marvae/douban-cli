import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveSubject } from '../commands/resolve.ts';
import { CliArgumentError } from '../utils/error.ts';

const { searchBooks, searchMovies, resolveBookIdByIsbn, getOptionalSessionCookies, canPrompt, ask } = vi.hoisted(() => ({
  searchBooks: vi.fn(), searchMovies: vi.fn(), resolveBookIdByIsbn: vi.fn(),
  getOptionalSessionCookies: vi.fn(), canPrompt: vi.fn(), ask: vi.fn()
}));
vi.mock('../api/book.js', async original => ({
  ...await original<typeof import('../api/book.ts')>(), searchBooks, resolveBookIdByIsbn
}));
vi.mock('../api/search.js', () => ({ searchMovies }));
vi.mock('../auth/index.js', () => ({ getOptionalSessionCookies }));
vi.mock('../ui/prompt.js', () => ({ canPrompt, ask }));

const editions = [
  { id: '1', title: '三体Ⅱ' },
  { id: '2567698', title: '三体', meta: '2008', rating: '8.8' },
  { id: '6414884', title: '三体', meta: '2016', rating: '9.1' }
];

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  searchBooks.mockResolvedValue(editions);
  canPrompt.mockReturnValue(true);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it('extracts only matching subject IDs without searching pasted links', async () => {
  await expect(resolveSubject('movie', 'https://m.douban.com/tv/subject/123/?from=share#more', true))
    .resolves.toMatchObject({ id: '123', searched: false });
  await expect(resolveSubject('book', 'https://book.douban.com/subject/456', true))
    .resolves.toMatchObject({ id: '456', searched: false });
  for (const url of ['https://book.douban.com/subject/456/', 'https://movie.douban.com.example/subject/123/',
    'https://movie.douban.com/subject/123/episode/2/', 'https://dou.ban/example']) {
    await expect(resolveSubject('movie', url, true)).rejects.toBeInstanceOf(CliArgumentError);
  }
  expect(getOptionalSessionCookies).not.toHaveBeenCalled();
  expect(searchMovies).not.toHaveBeenCalled();
  expect(searchBooks).not.toHaveBeenCalled();
});

it('distinguishes numeric titles from explicit IDs', async () => {
  await expect(resolveSubject('movie', 'id:1917', true)).resolves.toEqual({ id: '1917', searched: false });
  searchMovies.mockResolvedValue([{ id: '1234567', title: '2046' }]);
  await expect(resolveSubject('movie', '2046', true)).resolves.toMatchObject({ id: '1234567', searched: true });
});

it('never searches an ISBN or sends a mistyped one for resolution', async () => {
  resolveBookIdByIsbn.mockResolvedValue('2567698');
  await expect(resolveSubject('book', '978-7-5366-9293-1', true)).rejects.toBeInstanceOf(CliArgumentError);
  await expect(resolveSubject('book', '978-7-5366-9293-0', true)).resolves.toEqual({ id: '2567698', searched: false });
  expect(resolveBookIdByIsbn).toHaveBeenCalledOnce();
  expect(searchBooks).not.toHaveBeenCalled();
});

it('returns only exact editions when a pipe cannot prompt', async () => {
  canPrompt.mockReturnValue(false);
  await expect(resolveSubject('book', '三体', false)).rejects.toMatchObject({
    code: 'AMBIGUOUS', matches: editions.slice(1)
  });
  expect(ask).not.toHaveBeenCalled();
});

it('selects by the displayed edition number, not the raw search position', async () => {
  ask.mockResolvedValue('2');
  await expect(resolveSubject('book', '三体', false)).resolves.toMatchObject(editions[2]);
  expect(ask).toHaveBeenCalledOnce();
});

it('cancels rather than choosing the first edition', async () => {
  ask.mockResolvedValue('q');
  await expect(resolveSubject('book', '三体', false)).rejects.toThrow('已取消');
});

it('warns when the only result is not an exact title', async () => {
  searchBooks.mockResolvedValue([editions[0]]);
  await expect(resolveSubject('book', '三体全集', false)).resolves.toMatchObject({ id: '1' });
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('未找到'));
});

it('picks the exact movie even when a sequel ranks first', async () => {
  searchMovies.mockResolvedValue([{ id: '1', title: '沙丘2' }, { id: '2', title: '沙丘' }]);
  await expect(resolveSubject('movie', '沙丘', false)).resolves.toMatchObject({ id: '2', searched: true });
  expect(ask).not.toHaveBeenCalled();
});

it('returns movie and TV candidates without prompting in JSON mode even in a terminal', async () => {
  searchMovies.mockResolvedValue([
    { id: '1', title: '醉梦', type: 'tv', year: '2026' },
    { id: '2', title: '醉梦', type: 'movie', year: '2024' }
  ]);
  await expect(resolveSubject('movie', '醉梦', true)).rejects.toMatchObject({
    code: 'AMBIGUOUS', matches: [
      { id: '1', meta: expect.stringContaining('剧集') },
      { id: '2', meta: expect.stringContaining('电影') }
    ]
  });
  expect(ask).not.toHaveBeenCalled();
});
