import assert from 'node:assert/strict';
import { pause, runCli } from './run-cli.mjs';

const [group = 'smoke', user, ...extra] = process.argv.slice(2);
const rating = data => data.value > 0 && data.count > 0 && data.stars.length === 5 && data.stars.some(n => n > 0);
const posts = data => data.items.length > 0 && data.items.length <= 3 && data.items.every(row => row.content.trim());
const resolved = data => data.items[0].matches.some(row => row.id === '1889243' && row.exact);
const collection = data => data.user.id === user && (data.items.length === 0
  ? data.total === 0
  : data.items.length <= 3 && data.items.every(row => /^\d+$/.test(row.id) && row.title.trim()));

// Each case declares its maximum number of GETs, including redirects.
const groups = {
  smoke: [['weekly --tv'], ['book chart 小说'], ['search 星际穿越']],
  movie: [
    ['movie 1889243', 2, data => data.title === '星际穿越' && data.rating_count > 0],
    ['rating 1889243', 2, rating], ['resolve 星际穿越', 1, resolved]
  ],
  book: [
    ['book search 活着'],
    ['book info 2567698', 4, data => data.title.includes('三体') && data.author.includes('刘慈欣')]
  ],
  isbn: [['book resolve 9787536692930', 2, data => data.items[0].status === 'isbn' && /^\d+$/.test(data.items[0].id)]],
  charts: [['rank 科幻'], ['tv 英剧'], ['trending --movie'], ['top250'], ['book top250']],
  releases: [['hot'], ['now'], ['coming'], ['book new 科学新知']],
  social: [
    ['comments 1889243 -n 3', 1, posts], ['reviews 1889243 -n 3', 1, posts],
    ['list 240962 -n 3', 2, data => data.title.trim() && data.items.length === 3 && data.next_start === 3]
  ],
  reading: [
    ['book comments 2567698 -n 3', 1, posts], ['book reviews 2567698 -n 3', 1, posts],
    ['book notes 2567698 -n 3', 1, posts], ['book rating 2567698', 2, rating]
  ],
  collection: [['user <id> --meta -n 3', 1, collection], ['book user <id> --meta -n 3', 1, collection]],
  calendar: [
    ['movie 2373195 --episode 1', 2, data => data.episode.number === 1 && data.episode.broadcast_date],
    ['calendar 26302614 --from 2015-11-06 --days 3', 3, data => data.items[0].airings.some(slot => slot.episodes.includes(1))]
  ]
};

function checkList(command, data) {
  const rows = data.items ?? data;
  assert.ok(Array.isArray(rows) && rows.length > 0 && rows.length <= 3, 'Invalid page size');
  const domain = command.startsWith('book ') ? 'book' : 'movie';
  for (const row of rows) {
    assert.match(row.id, /^\d+$/);
    assert.ok(row.title.trim(), 'Missing title');
    assert.equal(row.url, `https://${domain}.douban.com/subject/${row.id}/`);
  }
  if (command === 'search 星际穿越') assert.ok(rows.some(row => row.id === '1889243' && row.title === '星际穿越'), 'Known title missing');
}

const validArgs = group === 'collection' ? /^\w[\w-]*$/.test(user ?? '') : user === undefined;
if (!Object.hasOwn(groups, group) || extra.length || !validArgs) {
  console.log('Usage: npm run test:live -- [group]  (collection requires a public user ID)');
  for (const [name, cases] of Object.entries(groups)) console.log(`${name}: ${cases.map(([cmd]) => cmd).join(', ')}`);
  process.exit(group === '--help' ? 0 : 1);
}

const cases = groups[group];
const max = cases.reduce((total, [, requests = 1]) => total + requests, 0);
assert.ok(max <= 5, 'Split the group before adding more requests');
console.log(`Anonymous reads: up to ${max} requests, 20 seconds apart.`);
for (const [index, [command, liveRequests = 1, check]] of cases.entries()) {
  if (index) await pause();
  console.log(`Checking douban ${command}…`);
  const args = command.split(' ').map(arg => arg === '<id>' ? user : arg);
  if (!check) args.push('-n', '3');
  const { status, stdout, stderr } = runCli([...args, '--json'], { liveRequests });
  assert.equal(status, 0, stderr || `${command} failed`);
  assert.equal(stderr, '', `Unexpected warning: ${stderr}`);
  const data = JSON.parse(stdout);
  assert.ok(!data.partial && !data.warnings?.length, 'Incomplete response');
  if (check) assert.ok(check(data), `Unexpected result: ${command}`);
  else checkList(command, data);
  const rows = data.items ?? data;
  console.log(`✓ ${command}${Array.isArray(rows) ? `: ${rows.length} results` : ''}`);
}
