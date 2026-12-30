export interface PaginationPage<T> {
  items: T[];
  total?: number;
  hasMore: boolean;
  /** Current page is incomplete. Advancing by a full page would skip entries. */
  interrupted?: boolean;
}

interface ReadlineLike {
  question(query: string, callback: (answer: string) => void): void;
  close(): void;
  once(event: 'close', listener: () => void): this;
  removeListener(event: 'close', listener: () => void): this;
}

interface PaginationOptions<T> {
  fetchPage: (page: number) => Promise<PaginationPage<T>>;
  renderPage: (items: T[], page: number, total: number | undefined, hasMore: boolean) => void;
  startPage?: number;
  pageSize?: number;
  prompt?: string;
  interactive?: boolean;
  createReadline?: () => ReadlineLike;
  writeMessage?: (message: string) => void;
}

function question(rl: ReadlineLike, prompt: string) {
  return new Promise<string>(resolve => {
    const onClose = () => resolve('q');
    rl.once('close', onClose);
    rl.question(prompt, answer => {
      rl.removeListener('close', onClose);
      resolve(answer.trim().toLowerCase());
    });
  });
}

/** Return the requested page, or a message to display without reprinting the table. */
function navigate(answer: string, page: number, hasMore: boolean, max?: number): number | string {
  if (!answer || answer === 'n') return hasMore ? page + 1 : '已到最后一页';
  if (answer === 'p') return page > 1 ? page - 1 : '已经是第一页';
  const jump = answer.match(/^g\s+(\d+)$/);
  if (!jump) return '无效操作。请使用回车/n、p、g <页码> 或 q。';
  const target = Number(jump[1]);
  if (!Number.isSafeInteger(target) || target < 1) return '页码必须是安全范围内的正整数';
  if (max !== undefined && target > max) return `页码超出范围，共 ${max} 页`;
  return target;
}

export async function withPagination<T>({
  fetchPage,
  renderPage,
  startPage = 1,
  pageSize,
  prompt = '回车/n 下一页，p 上一页，g <页码> 跳转，q 退出: ',
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  createReadline,
  writeMessage = console.log
}: PaginationOptions<T>): Promise<void> {
  let rl: ReadlineLike | undefined;
  if (interactive) {
    rl = createReadline?.() ?? (await import('node:readline')).createInterface({ input: process.stdin, output: process.stdout });
  }
  const cache = new Map<number, PaginationPage<T>>();
  let page = startPage;
  try {
    for (;;) {
      const current = cache.get(page) ?? await fetchPage(page);
      cache.set(page, current);
      const { items, total, hasMore, interrupted } = current;
      renderPage(items, page, total, hasMore);
      if (interrupted) return;
      if (!hasMore) writeMessage('\n已到最后一页');
      if (!rl) {
        if (hasMore) writeMessage(`\n还有更多，加 --page ${page + 1} 查看下一页`);
        return;
      }
      if (!hasMore && page === 1) return;

      const max = total === undefined || pageSize === undefined ? undefined : Math.max(1, Math.ceil(total / pageSize));
      const label = max === undefined ? `第 ${page} 页` : `第 ${page}/${max} 页`;
      let next: number | string;
      do {
        const answer = await question(rl, `[${label}] ${prompt}`).catch(() => 'q');
        if (answer === 'q') return;
        next = navigate(answer, page, hasMore, max);
        if (typeof next === 'string') writeMessage(next);
      } while (typeof next === 'string');
      page = next;
    }
  } finally {
    rl?.close();
  }
}
