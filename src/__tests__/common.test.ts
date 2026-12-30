import { describe, expect, it, vi } from 'vitest';
import { HttpClient, HttpRequestError } from '../api/common.ts';

describe('HTTP reads', () => {
  it('retries retryable GET responses and respects Retry-After', async () => {
    const delays: number[] = [];
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('busy', {
        status: 429,
        headers: { 'Content-Type': 'text/plain', 'Retry-After': '2' }
      }))
      .mockResolvedValueOnce(new Response('<html>ok</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      }));
    const client = new HttpClient({
      fetchImpl: fetchMock,
      maxAttempts: 2,
      maxRetryDelayMs: 5000,
      sleep: async (delayMs) => { delays.push(delayMs); },
      random: () => 0
    });

    await expect(client.getHtml('https://movie.douban.com/test')).resolves.toContain('ok');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([2000]);
  });

  it.each([null, '0', '120'])('stops on 429 without a usable cooldown (Retry-After: %s)', async delay => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('busy', {
      status: 429,
      headers: delay ? { 'Retry-After': delay } : undefined
    }));
    const sleep = vi.fn();
    const client = new HttpClient({ fetchImpl: fetchMock, sleep, maxRetryDelayMs: 10000 });

    await expect(client.getHtml('https://movie.douban.com/test')).rejects.toMatchObject({
      status: 429, attempts: 1
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('rejects challenge pages with a structured error', async () => {
    const client = new HttpClient({
      fetchImpl: async () => new Response('<form name="sec" id="sec">安全验证</form>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      }),
      maxAttempts: 1
    });

    await expect(client.getHtml('https://movie.douban.com/test')).rejects.toMatchObject({
      code: 'CHALLENGE',
      url: 'https://movie.douban.com/test'
    } satisfies Partial<HttpRequestError>);
  });

  it('validates JSON content type before decoding', async () => {
    const client = new HttpClient({
      fetchImpl: async () => new Response('<html>not json</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      }),
      maxAttempts: 1
    });

    await expect(client.getJson('https://movie.douban.com/api')).rejects.toMatchObject({
      code: 'CONTENT_TYPE'
    } satisfies Partial<HttpRequestError>);
  });
});
