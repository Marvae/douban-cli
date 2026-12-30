// Preloaded only in CLI tests, never shipped. Offline tests cannot reach Douban.
import { pause } from './run-cli.mjs';

const budget = Number(process.env.DOUBAN_TEST_LIVE || 0);
const upstream = globalThis.fetch;
let count = 0;
let queue = Promise.resolve();

function stop(message) {
  console.error(`CLI test stopped: ${message}`);
  process.exit(1);
}

async function read(url, headers) {
  if (++count > budget) stop('request limit reached');
  if (count > 1) await pause();
  // Start the timeout after pacing, not when the CLI first queued this read.
  const response = await upstream(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  if (url.hostname === 'book.douban.com' && url.pathname.startsWith('/isbn/') && [301, 302].includes(response.status)) {
    const target = URL.parse(response.headers.get('location') ?? '', url);
    if (target?.origin === url.origin && /^\/subject\/\d+\/?$/.test(target.pathname)) return read(target, headers);
  }
  if (!response.ok) stop(`HTTP ${response.status} from ${url.hostname}`);
  const json = url.hostname === 'm.douban.com' || url.hostname === 'api.tvmaze.com' || url.pathname.startsWith('/j/');
  if (json && !response.headers.get('content-type')?.includes('json')) stop(`expected JSON from ${url.hostname}`);
  const body = await response.clone().text();
  if (/sec\.douban\.com|检测到有异常请求|访问豆瓣的方式有点异常|ip_rate_limit|rate_limit_exceeded/i.test(body)
    || /<title[^>]*>\s*(登录豆瓣|豆瓣登录)|name="sec"|载入中[\s\S]*?(验证码|安全验证|机器人)/i.test(body)) {
    stop('verification, login or rate limit');
  }
  return response;
}

globalThis.fetch = (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (request.method !== 'GET' || request.headers.has('cookie') || request.headers.has('authorization')
    || !['https://m.douban.com', 'https://book.douban.com', 'https://movie.douban.com', 'https://api.tvmaze.com'].includes(url.origin)) {
    stop('only anonymous public GETs are allowed');
  }
  if (budget > 0 && budget <= 5) {
    // Detail and rating commands normally start multiple fetches concurrently.
    queue = queue.then(() => read(url, request.headers)).catch(error => stop(error.message));
    return queue;
  }
  if (count++ || url.origin !== 'https://m.douban.com' || url.pathname !== '/rexxar/api/v2/search/movie') {
    stop('unexpected request in offline CLI test');
  }
  return Promise.resolve(Response.json({ total: 2, items: ['1984', '2021'].map((year, i) => ({
    target_type: 'movie', target: { id: String(i + 1), title: '沙丘', year }
  })) }));
};
