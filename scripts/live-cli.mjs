import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { runCli } from './run-cli.mjs';

// Exercise three independent upstream formats without fixing volatile scores or ranks.
const cases = [
  ['weekly', '--tv'],
  ['book', 'chart', '小说'],
  ['search', '星际穿越']
];
for (const [index, args] of cases.entries()) {
  if (index) await wait(6000);
  const command = `douban ${args.join(' ')}`;
  console.log(`Checking ${command}…`);
  const { status, stdout, stderr } = runCli([...args, '-n', '3', '--json'], { live: true });
  assert.equal(status, 0, stderr || `${command} failed`);
  assert.equal(stderr, '', `Unexpected warning: ${stderr}`);
  const result = JSON.parse(stdout);
  const rows = args[0] === 'weekly' ? result.items : result;
  assert.ok(Array.isArray(rows) && rows.length > 0 && rows.length <= 3, 'Invalid page size');
  const domain = args[0] === 'book' ? 'book' : 'movie';
  for (const row of rows) {
    assert.match(row.id, /^\d+$/);
    assert.ok(row.title.trim(), 'Missing title');
    assert.equal(row.url, `https://${domain}.douban.com/subject/${row.id}/`);
  }
  if (args[0] === 'search') assert.ok(rows.some(row => row.id === '1889243' && row.title === '星际穿越'), 'Known title missing');
  console.log(`✓ ${command}: ${rows.length} results`);
}
