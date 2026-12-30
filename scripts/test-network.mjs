// Preloaded only in CLI tests, never shipped. Offline tests cannot reach Douban.
const live = process.env.DOUBAN_TEST_LIVE === '1';
const upstream = globalThis.fetch;
let requested = false;

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const { origin, pathname } = new URL(request.url);
  if (requested || request.method !== 'GET' || request.headers.has('cookie')
    || !['https://m.douban.com', 'https://book.douban.com'].includes(origin)) {
    console.error('CLI test stopped: only one anonymous public GET per case is allowed.');
    process.exit(1);
  }
  requested = true;
  if (live) {
    const response = await upstream(request, { redirect: 'error' });
    if (!response.ok) console.error(`Douban HTTP ${response.status}`);
    return response;
  }
  if (pathname !== '/rexxar/api/v2/search/movie') throw new Error('Unexpected request in offline CLI test');
  return Response.json({ total: 2, items: ['1984', '2021'].map((year, i) => ({
    target_type: 'movie', target: { id: String(i + 1), title: '沙丘', year }
  })) });
};
