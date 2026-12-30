import { describe, expect, it, vi } from 'vitest';
import { withPagination } from '../ui/pagination.ts';

async function paginate(answers: string[], options: { total?: number; startPage?: number; pageSize?: number; interactive?: boolean; interrupted?: boolean } = {}) {
  const { total = 2, startPage = 1, interactive = true, interrupted } = options;
  const question = vi.fn((_: string, reply: (answer: string) => void) => reply(answers.shift() ?? 'q'));
  const close = vi.fn();
  const fetchPage = vi.fn(async (page: number) => ({ items: [page], hasMore: page < total, total, interrupted }));
  const renderPage = vi.fn();
  const writeMessage = vi.fn();
  await withPagination({
    startPage, interactive, fetchPage, renderPage, writeMessage, pageSize: options.pageSize, prompt: 'next?',
    createReadline: () => ({ question, close, once: vi.fn(), removeListener: vi.fn() })
  });
  return { question, close, renderPage, writeMessage, fetched: fetchPage.mock.calls.map(([page]) => page) };
}

describe('pagination', () => {
  it.each([true, false])('stops on an interrupted page without skipping ahead (interactive: %s)', async interactive => {
    const { renderPage, question, writeMessage } = await paginate(['n'], { interactive, interrupted: true });
    expect(renderPage).toHaveBeenCalledOnce();
    expect(question).not.toHaveBeenCalled();
    expect(writeMessage).not.toHaveBeenCalled();
  });

  it('supports next, previous, and jump while caching visited pages', async () => {
    const { fetched, renderPage, close } = await paginate(['n', 'p', '', 'g 3', 'q', 'n'], { total: 4 });
    expect(fetched).toEqual([1, 2, 3]);
    expect(renderPage.mock.calls.map(([, page]) => page)).toEqual([1, 2, 1, 2, 3]);
    expect(close).toHaveBeenCalledOnce();
  });

  it('keeps the current page for boundary and invalid input', async () => {
    const { fetched, renderPage } = await paginate(['n', 'p', 'p', 'g 999', 'g 999999999999999999999', 'invalid', 'n', 'q'], { startPage: 2, pageSize: 1 });
    expect(fetched).toEqual([2, 1]);
    expect(renderPage.mock.calls.map(([, page]) => page)).toEqual([2, 1, 2]);
  });

  it('does not prompt when the first page is also the last page', async () => {
    const { question, close } = await paginate([], { total: 1 });
    expect(question).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it('renders exactly one page in non-interactive mode', async () => {
    const { fetched, renderPage, question, writeMessage } = await paginate([], { startPage: 2, total: 10, interactive: false });
    expect(fetched).toEqual([2]);
    expect(renderPage).toHaveBeenCalledWith([2], 2, 10, true);
    expect(question).not.toHaveBeenCalled();
    expect(writeMessage).toHaveBeenCalledWith(expect.stringContaining('--page 3'));
  });
});
