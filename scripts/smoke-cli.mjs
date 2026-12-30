import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runCli } from './run-cli.mjs';

// A standalone Skill should run the same CLI version as the package that ships it.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const skill = readFileSync(new URL('../skills/douban-cli/SKILL.md', import.meta.url), 'utf8');
const targets = [...skill.matchAll(/\bnpx[ \t]+([^\s`]+)/g)].map(match => match[1]);
assert.deepEqual([...new Set(targets)], [`${pkg.name}@${pkg.version}`], 'Update the npx version in skills/douban-cli/SKILL.md');

const run = (...args) => runCli(args);

const welcome = run();
assert.equal(welcome.status, 0);
assert.match(welcome.stdout, /常用命令/);
assert.match(welcome.stdout, /douban --help/);

const rootHelp = run('--help');
assert.equal(rootHelp.status, 0);
assert.match(rootHelp.stdout, /douban - 豆瓣命令行工具 v\d+/);
assert.match(rootHelp.stdout, /book new\|latest/);
assert.doesNotMatch(rootHelp.stdout, /book hot/);
assert.equal(rootHelp.stderr, '');

const loginHelp = run('login', '--help');
assert.equal(loginHelp.status, 0);
assert.match(loginHelp.stdout, /--cookie-stdin/);
assert.match(loginHelp.stdout, /--cookie-file <path>/);
assert.doesNotMatch(loginHelp.stdout, /--cookie\s+</);
assert.equal(loginHelp.stderr, '');
const retiredBrowser = run('login', '--browser', 'arc', '--json');
assert.equal(retiredBrowser.status, 1);
assert.equal(JSON.parse(retiredBrowser.stderr).error.code, 'INVALID_ARGUMENT');

const nonInteractiveBrowserLogin = run('login', '--open', '--json');
assert.equal(nonInteractiveBrowserLogin.status, 1);
assert.equal(nonInteractiveBrowserLogin.stdout, '');
const nonInteractiveBrowserLoginPayload = JSON.parse(nonInteractiveBrowserLogin.stderr);
assert.equal(nonInteractiveBrowserLoginPayload.error.code, 'AUTH_REQUIRED');
assert.match(nonInteractiveBrowserLoginPayload.error.message, /需要交互式终端/);

for (const args of [
  ['--cookie-stdin', '--json'],
  ['--cookie-stdin', '--browser', 'chrome', '--json']
]) {
  const invalidManualLogin = run('login', ...args);
  assert.equal(invalidManualLogin.status, 1);
  assert.equal(invalidManualLogin.stdout, '');
  assert.equal(JSON.parse(invalidManualLogin.stderr).error.code, 'INVALID_ARGUMENT');
}

const fakeCookieHeader = 'bid=SMOKE_TRACKING; dbcl2=SMOKE_ACCOUNT; ck=SMOKE_CSRF';
for (const args of [
  [`--cookie=${fakeCookieHeader}`, '--json'],
  ['--cookie-stdin', fakeCookieHeader, '--json']
]) {
  const rejectedCookieArgument = run('login', ...args);
  assert.equal(rejectedCookieArgument.status, 1);
  assert.equal(rejectedCookieArgument.stdout, '');
  assert.doesNotMatch(rejectedCookieArgument.stderr, /SMOKE_TRACKING|SMOKE_ACCOUNT|SMOKE_CSRF/);
}

const legacyHotHelp = run('book', 'hot', '--help');
assert.equal(legacyHotHelp.status, 0);
assert.match(legacyHotHelp.stdout, /--page/);

const oversizedBookChart = run('book', 'chart', '--limit', '21', '--json');
assert.equal(oversizedBookChart.status, 1);
assert.equal(oversizedBookChart.stdout, '');
const oversizedBookChartPayload = JSON.parse(oversizedBookChart.stderr);
assert.equal(oversizedBookChartPayload.error.code, 'INVALID_ARGUMENT');

for (const args of [['search'], ['book', 'search']]) {
  const blank = run(...args, '   ', '--json');
  assert.equal(blank.status, 1);
  assert.equal(blank.stdout, '');
  assert.equal(JSON.parse(blank.stderr).error.code, 'INVALID_ARGUMENT');
}

const missingArgument = run('search');
assert.equal(missingArgument.status, 1);
assert.equal(missingArgument.stdout, '');
assert.match(missingArgument.stderr, /\[INVALID_ARGUMENT\]/);

const missingArgumentJson = run('search', '--json');
assert.equal(missingArgumentJson.status, 1);
assert.equal(missingArgumentJson.stdout, '');
const missingPayload = JSON.parse(missingArgumentJson.stderr);
assert.equal(missingPayload.ok, false);
assert.equal(missingPayload.error.code, 'INVALID_ARGUMENT');
assert.equal(missingPayload.error.command, 'search');

const invalidEnumJson = run('rank', '不存在', '--json');
assert.equal(invalidEnumJson.status, 1);
assert.equal(invalidEnumJson.stdout, '');
const enumPayload = JSON.parse(invalidEnumJson.stderr);
assert.equal(enumPayload.ok, false);
assert.equal(enumPayload.error.code, 'INVALID_ARGUMENT');
assert.equal(enumPayload.error.command, 'rank');

const unknownCommandJson = run('not-a-command', '--json');
assert.equal(unknownCommandJson.status, 1);
assert.equal(unknownCommandJson.stdout, '');
const unknownPayload = JSON.parse(unknownCommandJson.stderr);
assert.equal(unknownPayload.ok, false);
assert.equal(unknownPayload.error.code, 'UNKNOWN_COMMAND');

// Exercise a real Agent path through the compiled CLI. The fixture permits one
// request, so resolving the same title twice must reuse the search results.
const batch = runCli(['resolve', '--file', '-', '--json', '--delay', '0'], {
  input: JSON.stringify(['沙丘', { title: '沙丘', year: 2021 }])
});
assert.equal(batch.status, 0, batch.stderr);
assert.equal(batch.stderr, '');
const { items } = JSON.parse(batch.stdout);
assert.deepEqual(items.map(row => [row.status, row.id]), [['ambiguous', undefined], ['matched', '2']]);

const capabilities = JSON.parse(run('capabilities', '--json').stdout);
for (const name of ['rate', 'book unmark', 'edit', 'review', 'follow']) {
  assert.ok(capabilities.accountWrites.includes(name), `Missing account write: ${name}`);
}
assert.ok(!capabilities.accountWrites.includes('record'));
assert.ok(!capabilities.commands['book hot']);

const pipedEdit = runCli(['edit', '--file', '-', '--json'], {
  input: '[{"id":"123","status":"watched"}]'
});
assert.equal(pipedEdit.status, 1);
assert.equal(pipedEdit.stdout, '');
assert.equal(JSON.parse(pipedEdit.stderr).error.code, 'INVALID_ARGUMENT');

console.log('CLI smoke tests passed (offline)');
